import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { recordActivity } from '@/lib/activity';
import { businessFileName } from '@/lib/branding';
import { currentParties } from '@/lib/revenue/invoices';
import { buildStatementPdf } from '@/lib/revenue/statement-pdf';
import { getStatement } from '@/lib/revenue/statements';
import { getBusinessSettings, readCurrentLogo } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { downloadRefused, downloadNotFound, downloadBadRequest } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';
// pdfkit reads font metrics from disk, so this runs on Node, not the edge.
export const runtime = 'nodejs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isDay(value: string | null): value is string {
  return value !== null && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/**
 * One buyer's statement for a period, as a PDF: `?buyer=<id>&from=<day>&to=<day>`.
 * Authorizes for itself. A buyer who is not the current shop's answers 404,
 * as one that does not exist. Only with Credit switched on.
 */
export async function GET(request: NextRequest) {
  const auth = await authorize('revenue:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }
  const business = await getBusinessSettings();
  if (!business.features.credit) {
    return downloadNotFound();
  }
  const params = request.nextUrl.searchParams;
  const buyer = params.get('buyer') ?? '';
  const from = params.get('from');
  const to = params.get('to');
  if (!/^\d{1,15}$/.test(buyer) || !isDay(from) || !isDay(to) || from > to) {
    return downloadBadRequest('Choose a buyer, and a period that does not end before it starts.');
  }

  const shop = await currentShop();
  const statement = await getStatement(shop.id, Number(buyer), from, to, business.timezone);
  if (!statement) return downloadNotFound();
  const [parties, logo] = await Promise.all([currentParties(statement.buyerId), readCurrentLogo()]);

  const pdf = await buildStatementPdf(statement, {
    seller: parties.seller,
    billTo: parties.billTo,
    business,
    logo,
    generatedAt: new Date(),
    generatedBy: auth.principal.displayName ?? auth.principal.email,
    shopName: shop.name,
  });

  // A download leaves no row behind, so it is recorded explicitly.
  await recordActivity(
    auth.principal,
    'statement_exported',
    { shopId: shop.id, buyerId: statement.buyerId, from, to, bytes: pdf.length },
    await requestMeta(),
  );

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-statement-${statement.buyerId}-${to}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
