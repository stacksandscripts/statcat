import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { recordActivity } from '@/lib/activity';
import { getReport } from '@/lib/reporting/service';
import { currentShop } from '@/lib/shops/current';
import { getFirstRecordedDate } from '@/lib/reporting/queries';
import { runningVersion } from '@/lib/release/notice';
import { buildReportCsv, exportFilename } from '@/lib/reporting/csv';
import { resolveRange } from '@/lib/reporting/range';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { downloadRefused } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';

/**
 * Filtered CSV export.
 *
 * Authorizes for itself rather than trusting that the reports page linked here,
 * and returns a status code rather than an HTML login page, because this is
 * fetched as a file.
 */
export async function GET(request: NextRequest) {
  const auth = await authorize('revenue:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }

  const params = request.nextUrl.searchParams;
  const shop = await currentShop();
  const shopId = shop.id;
  // Passed so an "All time" range is not cut short by the length cap.
  const range = resolveRange(
    {
      from: params.get('from') ?? undefined,
      to: params.get('to') ?? undefined,
      group: params.get('group') ?? undefined,
    },
    await businessToday(),
    await getFirstRecordedDate(shopId),
  );

  const report = await getReport(shopId, range.from, range.to, range.grouping);

  const business = await getBusinessSettings();
  const csv = buildReportCsv(report, {
    business,
    shopName: shop.name,
    generatedAt: new Date(),
    generatedBy: auth.principal.displayName ?? auth.principal.email,
    appVersion: runningVersion() ?? 'development build',
  });

  // An export leaves no row behind, so it is recorded explicitly. Otherwise
  // "who took a copy of the books, and when" has no answer.
  await recordActivity(
    auth.principal,
    'report_exported',
    { shopId, from: range.from, to: range.to, grouping: range.grouping, bytes: csv.length },
    await requestMeta(),
  );

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${exportFilename(report, shop.name, business)}"`,
      // A financial export should never be served from a shared cache.
      'Cache-Control': 'no-store',
    },
  });
}
