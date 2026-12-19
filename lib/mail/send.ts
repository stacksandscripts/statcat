import { createTransport } from 'nodemailer';
import { mailSettings } from './settings';

export interface OutgoingMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

/** Something that delivers a message. The real one is SMTP; tests pass their own. */
export type MailSender = (mail: OutgoingMail) => Promise<void>;

/**
 * Sends over SMTP with the settings in the environment. TLS is required,
 * from the start or by STARTTLS: a reset link sent in clear is a password sent
 * in clear. Bounded timeouts, so a mail server that hangs costs seconds, not a
 * request held open.
 */
export const smtpSender: MailSender = async (mail) => {
  const settings = mailSettings();
  if (!settings) throw new Error('Mail is not set up.');
  const transport = createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    requireTLS: !settings.secure,
    auth: settings.user ? { user: settings.user, pass: settings.password ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  await transport.sendMail({
    from: settings.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
  });
};
