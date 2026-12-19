import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { recordActivity } from '@/lib/activity';
import { getFirstRecordedDate } from '@/lib/reporting/queries';
import { getProfitAndLoss } from '@/lib/reporting/profit';
import { buildProfitPdf } from '@/lib/reporting/profit-pdf';
import { previousRange } from '@/lib/reporting/pdf-summary';
import { resolveRange } from '@/lib/reporting/range';
import { businessToday } from '@/lib/reporting/today';
import { currentShop } from '@/lib/shops/current';
import { shopFileName } from '@/lib/shops/names';
import { businessFileName } from '@/lib/branding';
import { getBusinessSettings, readCurrentLogo } from '@/lib/settings/business';
import { downloadRefused } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';
// pdfkit reads its fonts from disk, so this runs on Node, not the edge.
export const runtime = 'nodejs';

/**
 * Profit and loss as a downloadable PDF. The owner's alone, as the page is
 * (cost:read): every figure at cost is. Answers with a status rather than a
 * login page, because it is fetched as a file.
 */
export async function GET(request: NextRequest) {
  const auth = await authorize('cost:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }

  const params = request.nextUrl.searchParams;
  const today = await businessToday();
  const shop = await currentShop();
  const firstRecorded = await getFirstRecordedDate(shop.id);
  const range = resolveRange(
    { from: params.get('from') ?? undefined, to: params.get('to') ?? undefined },
    today,
    firstRecorded,
  );
  const before = previousRange(range.from, range.to);
  const compare = firstRecorded !== null && firstRecorded <= before.to;
  const business = await getBusinessSettings();
  const options = { gramsPerOunce: business.gramsPerOunce };

  const [pl, previous, logo] = await Promise.all([
    getProfitAndLoss(shop.id, range.from, range.to, options),
    compare ? getProfitAndLoss(shop.id, before.from, before.to, options) : null,
    readCurrentLogo(),
  ]);

  const pdf = await buildProfitPdf(pl, previous, {
    business,
    logo,
    generatedAt: new Date(),
    generatedBy: auth.principal.displayName ?? auth.principal.email,
    shopName: shop.name,
  });

  await recordActivity(
    auth.principal,
    'report_exported',
    {
      format: 'pdf',
      report: 'profit',
      shopId: shop.id,
      from: range.from,
      to: range.to,
      bytes: pdf.length,
    },
    await requestMeta(),
  );

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-${shopFileName(shop.name)}-profit-${range.from}-to-${range.to}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
