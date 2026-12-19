import { NextResponse, type NextRequest } from 'next/server';
import { authorize, requestMeta } from '@/lib/auth/current';
import { recordActivity } from '@/lib/activity';
import { businessFileName } from '@/lib/branding';
import { getAdvanceOwed, getPayPayments, getPayPerson } from '@/lib/revenue/pay';
import { buildPaySummaryPdf } from '@/lib/revenue/pay-summary-pdf';
import { isValidDate } from '@/lib/reporting/range';
import { getBusinessSettings, readCurrentLogo } from '@/lib/settings/business';
import { downloadRefused, downloadNotFound, downloadBadRequest } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';
// pdfkit reads font metrics from disk, so this runs on Node, not the edge.
export const runtime = 'nodejs';

/**
 * One person's pay for a period, as a PDF: `?from=<day>&to=<day>`, covering
 * every shop. Authorizes for itself, and is the owner's alone (pay:read), as
 * the Pay page is. Someone not on the Staff list answers 404.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await authorize('pay:read');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }
  const { id } = await context.params;
  const params = request.nextUrl.searchParams;
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  if (!/^\d{1,15}$/.test(id) || !isValidDate(from) || !isValidDate(to) || from > to) {
    return downloadBadRequest('Choose a person, and a period that does not end before it starts.');
  }

  const person = await getPayPerson(Number(id));
  if (!person) return downloadNotFound();
  const [business, payments, logo, advanceOwedCents] = await Promise.all([
    getBusinessSettings(),
    getPayPayments(person.id, from, to),
    readCurrentLogo(),
    getAdvanceOwed(person.id),
  ]);

  const pdf = await buildPaySummaryPdf(
    { name: person.name, from, to, terms: person, payments, advanceOwedCents },
    {
      business,
      logo,
      generatedAt: new Date(),
      generatedBy: auth.principal.displayName ?? auth.principal.email,
    },
  );

  // A download leaves no row behind, so it is recorded explicitly.
  await recordActivity(
    auth.principal,
    'pay_summary_exported',
    { staffId: person.id, from, to, bytes: pdf.length },
    await requestMeta(),
  );

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${businessFileName(business)}-pay-${person.id}-${to}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
