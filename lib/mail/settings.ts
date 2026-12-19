/**
 * Where the application sends mail from, read from the environment.
 *
 * Mail is optional. An install with none set up still works: "Forgot your
 * password?" tells people to ask the owner or an administrator for a reset
 * link instead. The backup alerts go through msmtp on the host
 * (ops/backup/notify.sh), which the application cannot reach, so the
 * application has settings of its own: the same mailbox can serve both.
 *
 *   SMTP_HOST       the mail server; unset means no mail
 *   SMTP_PORT       587 unless set
 *   SMTP_SECURE     "tls" to connect over TLS from the start (port 465);
 *                   otherwise STARTTLS is required
 *   SMTP_USER       the sign-in, usually the sending address
 *   SMTP_PASSWORD   the password, or an app password; a secret, kept in .env
 *   SMTP_FROM       the From address; SMTP_USER unless set
 *   APP_BASE_URL    the dashboard's address, which links in mail point to
 *
 * APP_BASE_URL is required for mail: building a link from the request's Host
 * header would let anyone who can reach the page send a reset link pointing at
 * a site of their choosing.
 */
export interface MailSettings {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string | undefined;
  readonly password: string | undefined;
  readonly from: string;
  readonly baseUrl: string;
}

export function mailSettings(
  env: Record<string, string | undefined> = process.env,
): MailSettings | null {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;

  const problems: string[] = [];
  const portText = env.SMTP_PORT?.trim() || '587';
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
    problems.push('SMTP_PORT must be a port number.');
  }
  const user = env.SMTP_USER?.trim() || undefined;
  const from = env.SMTP_FROM?.trim() || user;
  if (!from || !/^[^\s@<>]+@[^\s@<>]+$/.test(from)) {
    problems.push('SMTP_FROM (or SMTP_USER) must be the address mail is sent from.');
  }
  if (user && !env.SMTP_PASSWORD) problems.push('SMTP_PASSWORD is not set.');
  const baseUrl = env.APP_BASE_URL?.trim().replace(/\/+$/, '');
  if (!baseUrl || !/^https:\/\/[^/\s]+$/.test(baseUrl)) {
    problems.push(
      'APP_BASE_URL must be the dashboard’s https address, with no path, for links in mail.',
    );
  }
  if (problems.length > 0) {
    // Names only, never values: SMTP_PASSWORD is a secret.
    throw new Error(`Mail is set up wrongly:\n  ${problems.join('\n  ')}`);
  }

  return {
    host,
    port,
    secure: env.SMTP_SECURE?.trim().toLowerCase() === 'tls',
    user,
    password: env.SMTP_PASSWORD,
    from: from!,
    baseUrl: baseUrl!,
  };
}

/**
 * True when mail is set up, and set up correctly. Never throws: wrong settings
 * are logged (key names only) and the page falls back to "ask the owner".
 */
export function mailAvailable(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return mailSettings(env) !== null;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return false;
  }
}
