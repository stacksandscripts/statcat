import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { recordActivity } from '@/lib/activity';

import { getFirstRecordedDate, getReport } from '@/lib/reporting/queries';
import { getRangeBreakdown } from '@/lib/reporting/summary';
import { getStockAdjustments } from '@/lib/reporting/stock-adjustments';
import { pdfGrouping, previousRange } from '@/lib/reporting/pdf-summary';
import { buildReportPdf } from '@/lib/reporting/pdf';
import { shopFileName } from '@/lib/shops/names';
import { resolveRange } from '@/lib/reporting/range';
import { businessToday } from '@/lib/reporting/today';
import { currentShop } from '@/lib/shops/current';
import { businessFileName } from '@/lib/branding';
import { getBusinessSettings, readCurrentLogo } from '@/lib/settings/business';
import { downloadRefused } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';
// pdfkit reads font metrics from disk, so this route must run on Node rather
// than the edge runtime.
export const runtime = 'nodejs';

/**
 * The report as a downloadable PDF.
 *
 * Authorizes for itself rather than trusting the page that linked here, and
 * answers with a status code rather than an HTML login page, because this is
 * fetched as a file.
 */
export async function GET(request: NextRequest) {
  const auth = await authorize('revenue:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }

  const params = request.nextUrl.searchParams;
  const today = await businessToday();
  const shop = await currentShop();
  const shopId = shop.id;
  // Passed so an "All time" range is not cut short by the length cap.
  const firstRecorded = await getFirstRecordedDate(shopId);
  const range = resolveRange(
    {
      from: params.get('from') ?? undefined,
      to: params.get('to') ?? undefined,
      group: params.get('group') ?? undefined,
    },
    today,
    firstRecorded,
  );
  // The PDF stays readable: a long range is grouped more coarsely than the
  // screen's choice, and every day goes in the appendix when asked for.
  const grouping = pdfGrouping(range.from, range.to, range.grouping);
  const includeDays = params.get('days') === '1';
  const before = previousRange(range.from, range.to);
  // Compared only when something was recorded in the days before.
  const compare = firstRecorded !== null && firstRecorded <= before.to;
  const business = await getBusinessSettings();

  const [report, breakdown, previousReport, previousBreakdown, adjustments, logo] =
    await Promise.all([
      getReport(shopId, range.from, range.to, grouping),
      getRangeBreakdown(shopId, range.from, range.to),
      compare ? getReport(shopId, before.from, before.to, grouping) : null,
      compare ? getRangeBreakdown(shopId, before.from, before.to) : null,
      // Valued at cost only for someone who may see cost, as on the page.
      getStockAdjustments(shopId, range.from, range.to, {
        withCost: can(auth.principal, 'cost:read'),
        gramsPerOunce: business.gramsPerOunce,
      }),
      readCurrentLogo(),
    ]);

  const pdf = await buildReportPdf(
    {
      report,
      breakdown,
      previous:
        previousReport && previousBreakdown
          ? { report: previousReport, breakdown: previousBreakdown, ...before }
          : null,
      adjustments,
      includeDays,
    },
    {
      business,
      logo,
      generatedAt: new Date(),
      generatedBy: auth.principal.displayName ?? auth.principal.email,
      shopName: shop.name,
      today,
    },
  );

  // An export leaves no row behind, so it is recorded explicitly.
  await recordActivity(
    auth.principal,
    'report_exported',
    {
      format: 'pdf',
      shopId,
      from: range.from,
      to: range.to,
      grouping,
      includeDays,
      bytes: pdf.length,
    },
    await requestMeta(),
  );

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-${shopFileName(shop.name)}-${range.from}-to-${range.to}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
