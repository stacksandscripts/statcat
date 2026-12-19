import { NextResponse, type NextRequest } from 'next/server';
import { readCurrentLogo } from '@/lib/settings/business';

export const dynamic = 'force-dynamic';

/**
 * The business's logo.
 *
 * Open to anyone who can reach the install, because the sign-in page shows it
 * before anyone has signed in, as it shows the business's name. Pages ask for
 * it as /api/logo?v=<logo id>, so a new logo is a new address and the browser
 * may keep each one.
 *
 * Only PNG, JPEG and WebP are ever stored (the database checks the type and
 * the file's first bytes), and the response forbids the browser to guess
 * another type or run anything in it.
 */
export async function GET(request: NextRequest) {
  const logo = await readCurrentLogo();
  if (!logo) return new NextResponse(null, { status: 404 });

  const etag = `"${logo.sha256}"`;
  const versioned = request.nextUrl.searchParams.has('v');
  const headers = {
    'Content-Type': logo.contentType,
    ETag: etag,
    'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
  };
  if (request.headers.get('if-none-match') === etag) {
    return new NextResponse(null, { status: 304, headers });
  }
  return new NextResponse(new Uint8Array(logo.bytes), { headers });
}
