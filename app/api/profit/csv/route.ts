import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { recordActivity } from '@/lib/activity';
import { getFirstRecordedDate } from '@/lib/reporting/queries';
import { getProfitAndLoss } from '@/lib/reporting/profit';
import { buildBusinessProfitCsv, buildProfitCsv } from '@/lib/reporting/profit-csv';
import { getBusinessProfit, getFirstRecordedDateAnyShop } from '@/lib/reporting/profit-business';
import { askedRange, askedShop } from '@/lib/reporting/export-request';
import { businessToday } from '@/lib/reporting/today';
import { shopFileName } from '@/lib/shops/names';
import { businessFileName } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';
import { downloadRefused } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';

/**
 * Profit and loss as a CSV file, beside the PDF. The owner's alone, as the
 * page is (cost:read). Answers with a status rather than a login page,
 * because it is fetched as a file: also for dates that are not a range, a
 * `shops` that is not "all", and a session with no shop chosen
 * (lib/reporting/export-request.ts).
 */
export async function GET(request: NextRequest) {
  const auth = await authorize('cost:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }

  const params = request.nextUrl.searchParams;
  // The whole business, a column per shop, or the shop the session is in.
  // Anything else is refused: a misspelt value must not pass for one shop.
  const scope = params.get('shops');
  if (scope !== null && scope !== 'all') {
    return NextResponse.json({ error: 'shops is "all" or left out.' }, { status: 400 });
  }
  const allShops = scope === 'all';
  // The whole business needs no shop chosen: the owner works in every one.
  const asked = allShops ? null : await askedShop();
  if (asked && !asked.ok) return asked.response;
  const shop = asked?.value ?? null;
  const dates = askedRange(
    params,
    await businessToday(),
    shop ? await getFirstRecordedDate(shop.id) : await getFirstRecordedDateAnyShop(),
  );
  if (!dates.ok) return dates.response;
  const range = dates.value;
  const business = await getBusinessSettings();
  const options = { gramsPerOunce: business.gramsPerOunce };
  const context = {
    business,
    generatedAt: new Date(),
    generatedBy: auth.principal.displayName ?? auth.principal.email,
  };

  const csv = shop
    ? buildProfitCsv(await getProfitAndLoss(shop.id, range.from, range.to, options), {
        ...context,
        shopName: shop.name,
      })
    : buildBusinessProfitCsv(await getBusinessProfit(range.from, range.to, options), context);
  const fileShop = shop ? shopFileName(shop.name) : 'all-shops';

  await recordActivity(
    auth.principal,
    'report_exported',
    {
      format: 'csv',
      report: 'profit',
      shopId: shop ? shop.id : null,
      allShops,
      from: range.from,
      to: range.to,
      bytes: csv.length,
    },
    await requestMeta(),
  );

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-${fileShop}-profit-${range.from}-to-${range.to}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
