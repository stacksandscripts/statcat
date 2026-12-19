import { NextResponse } from 'next/server';
import { authorize } from '@/lib/auth/current';
import { BRIDGE_FILES, isBridgeFile, readBridgeFile } from '@/lib/claude/bridge-files';
import { downloadRefused, downloadNotFound } from '@/lib/auth/download';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * The downloads on the AI access page: /ai/bridge/statcat.mcpb,
 * /ai/bridge/statcat-bridge.mjs, statcat-plugin.zip and statcat-skill.zip
 * (lib/claude/bridge-files.ts). The owner's alone (claude:manage), like the
 * page; authorizes for itself.
 */
export async function GET(request: Request, context: { params: Promise<{ file: string }> }) {
  const auth = await authorize('claude:manage');
  if (!auth.ok) {
    return downloadRefused(request, auth.status);
  }
  const { file } = await context.params;
  if (!isBridgeFile(file)) return downloadNotFound();
  const bytes = await readBridgeFile(file);
  if (!bytes) {
    return NextResponse.json(
      { error: 'This build has no bridge. `npm run build` makes it.' },
      { status: 404 },
    );
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': BRIDGE_FILES[file],
      'Content-Disposition': `attachment; filename="${file}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
