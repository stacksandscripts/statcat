import { NextResponse } from 'next/server';
import { authorize } from '@/lib/auth/current';
import { getUpdateRequest } from '@/lib/release/request';

export const dynamic = 'force-dynamic';

/**
 * How the update asked for in Settings is going, for the page that waits on
 * it. The owner's (settings:edit). The page asking may be the version before
 * the one answering, so what is here may be added to but not renamed.
 */
export async function GET() {
  const auth = await authorize('settings:edit');
  if (!auth.ok) return NextResponse.json({ error: 'not allowed' }, { status: auth.status });
  const request = await getUpdateRequest();
  return NextResponse.json(
    { status: request?.status ?? null, stage: request?.stage ?? null },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
