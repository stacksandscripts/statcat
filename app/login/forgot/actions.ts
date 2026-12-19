'use server';

import { after } from 'next/server';
import { assertSameOrigin, requestMeta } from '@/lib/auth/current';
import { requestPasswordReset } from '@/lib/auth/password-reset';
import { mailSettings } from '@/lib/mail/settings';
import { smtpSender } from '@/lib/mail/send';
import { businessName } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';

export interface ForgotState {
  readonly error?: string;
  readonly sent?: boolean;
}

/**
 * Emails a reset link, if the address has an account and no limit stands.
 * The answer is the same either way (lib/auth/password-reset.ts), and the
 * mail goes after the response, so neither the words nor the time taken say
 * whether an account exists.
 */
export async function forgotAction(_prev: ForgotState, formData: FormData): Promise<ForgotState> {
  await assertSameOrigin();
  const email = String(formData.get('email') ?? '').trim();
  if (!email) return { error: 'Enter your email address.' };
  if (email.length > 320) return { sent: true };

  let settings = null;
  try {
    settings = mailSettings();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
  }
  const result = await requestPasswordReset(
    email,
    await requestMeta(),
    settings,
    businessName(await getBusinessSettings()),
  );
  if (result.outcome === 'unavailable') {
    return {
      error:
        'Email is not set up here, so a reset link cannot be sent. Ask the owner or an administrator to reset your password.',
    };
  }
  const mail = result.mail;
  if (mail) {
    after(async () => {
      try {
        await smtpSender(mail);
      } catch (error) {
        // Never the address or the link: the log is not the place for either.
        console.error(
          'Password reset email could not be sent:',
          error instanceof Error ? error.message : error,
        );
      }
    });
  }
  return { sent: true };
}
