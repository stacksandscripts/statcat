import type { Principal } from '@/lib/auth/authorize';
import type { RequestMeta } from '@/lib/auth/service';
import { clientAddress, trustedProxyHops } from '@/lib/auth/client-address';
import { getPool } from '@/lib/db/client';
import { readBusinessSettings } from '@/lib/settings/business';
import type { BusinessSettings } from '@/lib/settings/options';
import { listShops, type Shop } from '@/lib/shops/shops';
import { checkClaudeKey, readBearer, type ClaudeGrant } from './keys';

/**
 * Who is calling the Claude service, worked out once per request.
 *
 * A key reads as the owner who made it, so every query that already keeps
 * the owner's view (cost, who a salary paid) is shaped again by the key's
 * scopes before anything goes back. The shops are the key's, of those its
 * maker still works in, in the order they were added.
 */
export interface ClaudeContext {
  readonly grant: ClaudeGrant;
  readonly principal: Principal;
  readonly settings: BusinessSettings;
  readonly shops: readonly Shop[];
  readonly meta: RequestMeta;
}

export function claudeRequestMeta(request: Request): RequestMeta {
  return {
    ipAddress: clientAddress(request.headers.get('x-forwarded-for'), trustedProxyHops()),
    userAgent: request.headers.get('user-agent')?.slice(0, 512) ?? undefined,
  };
}

/**
 * The context for a request's key, or null when it carries none in force.
 * Every null is answered the same way, so a caller learns nothing about why.
 */
export async function authenticateClaude(request: Request): Promise<ClaudeContext | null> {
  const token = readBearer(request.headers.get('authorization'));
  if (!token) return null;
  const grant = await checkClaudeKey(getPool(), token);
  if (!grant) return null;

  const { rows } = await getPool().query<{
    id: string;
    email: string;
    display_name: string | null;
    role: Principal['role'];
    status: Principal['status'];
  }>(`SELECT id, email, display_name, role, status FROM app_users WHERE id = $1`, [grant.madeBy]);
  const user = rows[0];
  if (!user || user.role !== 'owner' || user.status !== 'active') return null;

  const [settings, shops] = await Promise.all([readBusinessSettings(), listShops()]);
  return {
    grant,
    principal: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: user.role,
      status: user.status,
      mustChangePassword: false,
    },
    settings,
    shops: shops.filter((shop) => grant.shopIds.includes(shop.id)),
    meta: claudeRequestMeta(request),
  };
}
