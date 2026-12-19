import { NextResponse, type NextRequest } from 'next/server';
import { servesPath, surfaceOf } from '@/lib/claude/surface';

/**
 * Keeps each face of the app to its own paths (lib/claude/surface.ts). The
 * Claude service, started with STATCAT_SURFACE=claude on its own port,
 * answers only /mcp and the liveness probe; the dashboard answers everything
 * but /mcp. A path the face does not serve is a plain 404 before any page,
 * session or route runs.
 */
export function proxy(request: NextRequest) {
  if (!servesPath(surfaceOf(), request.nextUrl.pathname)) {
    return new NextResponse(null, { status: 404 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
