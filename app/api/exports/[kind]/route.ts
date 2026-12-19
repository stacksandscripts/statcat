import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { recordActivity } from '@/lib/activity';
import { getFirstRecordedDate } from '@/lib/reporting/queries';
import { buildLedgerCsv, isLedgerKind } from '@/lib/reporting/ledger-export';
import { askedRange, askedShop } from '@/lib/reporting/export-request';
import { businessToday } from '@/lib/reporting/today';
import { shopFileName } from '@/lib/shops/names';
import { businessFileName } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';
import { downloadRefused, downloadNotFound } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';

/**
 * One kind of entry as a CSV file, a row per entry, for the accountant
 * (lib/reporting/ledger-export.ts). An administrator's or the owner's
 * (books:export); cost columns only for someone who may see cost. Answers
 * with a status rather than a login page, because it is fetched as a file:
 * also for dates that are not a range and for a session with no shop chosen
 * (lib/reporting/export-request.ts). Every download is recorded.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ kind: string }> }) {
  const auth = await authorize('books:export');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }
  const { kind } = await context.params;
  if (!isLedgerKind(kind)) {
    return downloadNotFound('export');
  }

  const asked = await askedShop();
  if (!asked.ok) return asked.response;
  const shop = asked.value;
  // The first entry is passed so an "All time" range is within the length cap.
  const dates = askedRange(
    request.nextUrl.searchParams,
    await businessToday(),
    await getFirstRecordedDate(shop.id),
  );
  if (!dates.ok) return dates.response;
  const range = dates.value;
  const business = await getBusinessSettings();

  const { csv, rows } = await buildLedgerCsv(kind, shop.id, range.from, range.to, {
    business,
    shopName: shop.name,
    generatedAt: new Date(),
    generatedBy: auth.principal.displayName ?? auth.principal.email,
    seesCost: can(auth.principal, 'cost:read'),
  });

  await recordActivity(
    auth.principal,
    'report_exported',
    {
      format: 'csv',
      kind,
      shopId: shop.id,
      from: range.from,
      to: range.to,
      rows,
      bytes: csv.length,
    },
    await requestMeta(),
  );

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-${shopFileName(shop.name)}-${kind}-${range.from}-to-${range.to}.csv"`,
      // A financial export should never be served from a shared cache.
      'Cache-Control': 'no-store',
    },
  });
}
