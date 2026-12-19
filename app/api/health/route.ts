import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Liveness probe.
 *
 * Deliberately free of dependencies: it answers whether the web process is up,
 * nothing more. Phase 9 adds a separate readiness endpoint that checks the
 * database, backup freshness, and WAL archive health, so that a database
 * problem does not cause the container to be restarted pointlessly.
 */
export function GET() {
  return NextResponse.json({
    status: 'ok',
    service: 'statcat',
    time: new Date().toISOString(),
  });
}
