import { getPool } from '@/lib/db/client';
import type { MailSettings } from '@/lib/mail/settings';
import type { OutgoingMail } from '@/lib/mail/send';
import { recordAuthEvent, type RequestMeta } from './service';
import { createSetupToken, hashSetupToken, setupPath, setupTokenExpiry } from './setup-token';

/**
 * "Forgot your password?": a one-time link emailed to the account's own address.
 *
 * The link is the setup link an administrator can hand out (one live link per
 * account, only its hash stored, spent by the same step that sets the
 * password), with a shorter life. Setting a password through it ends every
 * session; it does not get past two-step sign-in, which still asks for the
 * code at the next sign-in.
 *
 * The answer is the same whatever the address: whether it has an account,
 * whether a link went, and whether a limit stopped it are never said, and the
 * mail is sent after the response so the time taken does not say either.
 */

/** How long an emailed link stays usable. */
export const EMAILED_RESET_TTL_MS = 30 * 60 * 1000;

export type ResetRequest =
  | { readonly outcome: 'unavailable' }
  | { readonly outcome: 'requested'; readonly mail?: OutgoingMail };

export async function requestPasswordReset(
  email: string,
  meta: RequestMeta,
  settings: MailSettings | null,
  businessName: string,
): Promise<ResetRequest> {
  if (!settings) return { outcome: 'unavailable' };

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Only an active account that has a password. One still waiting on its
    // invite is the administrator's to send a link to, and a stranger asking
    // here must not replace the invite they sent.
    const { rows } = await client.query<{ id: string; email: string }>(
      `SELECT id, email FROM app_users
        WHERE lower(email) = lower($1) AND status = 'active' AND password_hash IS NOT NULL
        FOR UPDATE`,
      [email],
    );
    const user = rows[0];
    await recordAuthEvent(client, 'password_reset_requested', {
      userId: user?.id ?? null,
      emailAttempted: email,
      meta,
    });
    if (!user) {
      await client.query('COMMIT');
      return { outcome: 'requested' };
    }
    const allowed = await client.query<{ ok: boolean }>(
      'SELECT password_reset_allowed($1, $2) AS ok',
      [user.id, meta.ipAddress ?? null],
    );
    if (!allowed.rows[0]?.ok) {
      await client.query('COMMIT');
      return { outcome: 'requested' };
    }

    const token = createSetupToken();
    const expiresAt = setupTokenExpiry(EMAILED_RESET_TTL_MS);
    await client.query(
      `UPDATE app_users SET setup_token_hash = $2, setup_token_expires_at = $3 WHERE id = $1`,
      [user.id, hashSetupToken(token), expiresAt],
    );
    await recordAuthEvent(client, 'password_reset_issued', {
      userId: user.id,
      detail: `emailed; link expires ${expiresAt.toISOString()}`,
      meta,
    });
    await client.query('COMMIT');
    return {
      outcome: 'requested',
      mail: resetMail(user.email, `${settings.baseUrl}${setupPath(token)}`, businessName),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** The message itself. Plain text: nothing in it can be made to look like something else. */
export function resetMail(to: string, link: string, businessName: string): OutgoingMail {
  const minutes = Math.round(EMAILED_RESET_TTL_MS / 60_000);
  return {
    to,
    subject: `Reset your ${businessName} password`,
    text: [
      `Someone asked to reset the password for ${to} on the ${businessName} dashboard.`,
      '',
      `To choose a new password, open this link within ${minutes} minutes:`,
      '',
      link,
      '',
      'The link works once. Choosing a new password signs you out everywhere.',
      '',
      'If you did not ask for this, ignore this email: your password has not changed.',
    ].join('\n'),
  };
}
