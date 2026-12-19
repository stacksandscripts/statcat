import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { recordActivity } from '@/lib/activity';
import { businessFileName } from '@/lib/branding';
import { currentParties, getInvoice } from '@/lib/revenue/invoices';
import { buildInvoicePdf } from '@/lib/revenue/invoice-pdf';
import { getBusinessSettings, readCurrentLogo } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { downloadRefused, downloadNotFound } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';
// pdfkit reads font metrics from disk, so this runs on Node, not the edge.
export const runtime = 'nodejs';

/**
 * One invoice as a PDF. Authorizes for itself, and answers 404 for an
 * invoice that is not the current shop's, as for one that does not exist.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authorize('revenue:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }
  const { id } = await ctx.params;
  if (!/^\d{1,15}$/.test(id)) return downloadNotFound();

  const shop = await currentShop();
  const [invoice, business, logo] = await Promise.all([
    getInvoice(shop.id, Number(id)),
    getBusinessSettings(),
    readCurrentLogo(),
  ]);
  if (!invoice) return downloadNotFound();
  // A draft, or an invoice issued before the parties were kept, prints the
  // details as they stand; an issued one prints what it was issued with.
  const current =
    invoice.seller === null
      ? await currentParties(invoice.buyerId)
      : { seller: null, billTo: null };

  const pdf = await buildInvoicePdf(invoice, {
    currentSeller: current.seller,
    currentBillTo: current.billTo,
    business,
    logo,
    generatedAt: new Date(),
    generatedBy: auth.principal.displayName ?? auth.principal.email,
    shopName: shop.name,
  });

  // A download leaves no row behind, so it is recorded explicitly.
  await recordActivity(
    auth.principal,
    'invoice_exported',
    { shopId: shop.id, invoiceId: invoice.id, number: invoice.number, bytes: pdf.length },
    await requestMeta(),
  );

  // The number is the owner's prefix and digits; anything else is left out
  // of the file name rather than quoted into a header.
  const safeNumber = (invoice.number ?? `draft-${invoice.id}`).replace(/[^A-Za-z0-9._-]/g, '');
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-invoice-${safeNumber || invoice.id}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
