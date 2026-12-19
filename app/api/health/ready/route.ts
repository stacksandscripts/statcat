import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { getReadiness, readinessBody } from '@/lib/health/readiness';

export const dynamic = 'force-dynamic';

/**
 * Readiness probe.
 *
 * Unauthenticated, like the liveness probe beside it: a container probe or an
 * uptime check cannot sign in. So an anonymous caller gets the verdict alone,
 * and the checks behind it (which backups exist, how long since each
 * succeeded) go only to someone signed in who may read the Backups page; see
 * readinessBody. Never the `detail` column of backup_runs, which holds
 * pgBackRest's own error text and repository paths, to anyone.
 *
 * 503 only when the database is unreachable. A stale backup answers 200 with
 * `degraded`, because restarting the container would not renew a backup and
 * would take the shop's figures away while it tried.
 */
export async function GET() {
  const readiness = await getReadiness();
  // A failing database cannot resolve a session either; the verdict alone is
  // still the answer then.
  const principal = await currentUser().catch(() => null);
  const detailed = principal !== null && can(principal, 'backups:read');

  return NextResponse.json(readinessBody(readiness, detailed), {
    status: readiness.state === 'unavailable' ? 503 : 200,
    // Never cached: a probe asking twice must get two answers.
    headers: { 'Cache-Control': 'no-store' },
  });
}
