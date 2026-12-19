import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mailAvailable, mailSettings } from '@/lib/mail/settings';
import { resetMail } from '@/lib/auth/password-reset';

/** Mail settings, and the reset message, with no mail server involved. */

/** Made per run: no mail password is ever written down, even a pretend one. */
const SMTP_PASSWORD = randomBytes(12).toString('hex');

const GOOD = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_USER: 'dashboard@example.test',
  SMTP_PASSWORD,
  APP_BASE_URL: 'https://shop.example.test/',
};

describe('mailSettings', () => {
  it('is nothing when no mail server is named, which is a working install', () => {
    expect(mailSettings({})).toBeNull();
    expect(mailAvailable({})).toBe(false);
  });

  it('reads the settings, sending from the sign-in address over STARTTLS on 587', () => {
    expect(mailSettings(GOOD)).toEqual({
      host: 'smtp.example.test',
      port: 587,
      secure: false,
      user: 'dashboard@example.test',
      password: SMTP_PASSWORD,
      from: 'dashboard@example.test',
      baseUrl: 'https://shop.example.test',
    });
    expect(mailSettings({ ...GOOD, SMTP_PORT: '465', SMTP_SECURE: 'tls' })).toMatchObject({
      port: 465,
      secure: true,
    });
  });

  it('refuses a link address that is not https, or has a path, so a link cannot point elsewhere', () => {
    for (const bad of [
      undefined,
      'http://shop.example.test',
      'https://shop.example.test/x',
      'shop',
    ]) {
      expect(() => mailSettings({ ...GOOD, APP_BASE_URL: bad })).toThrow(/APP_BASE_URL/);
    }
  });

  it('names what is wrong without ever repeating the password', () => {
    let message = '';
    try {
      mailSettings({ ...GOOD, SMTP_PORT: 'seventy', SMTP_FROM: 'not an address' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/SMTP_PORT/);
    expect(message).toMatch(/SMTP_FROM/);
    expect(message).not.toContain(SMTP_PASSWORD);
    expect(mailAvailable({ ...GOOD, SMTP_PORT: 'seventy' })).toBe(false);
  });

  it('wants a password whenever it signs in', () => {
    expect(() => mailSettings({ ...GOOD, SMTP_PASSWORD: '' })).toThrow(/SMTP_PASSWORD/);
  });
});

describe('resetMail', () => {
  it('names the business and the account, carries the link and says how long it lasts', () => {
    const mail = resetMail(
      'sam@example.test',
      'https://shop.example.test/setup/abc',
      'Corner Shop',
    );
    expect(mail.to).toBe('sam@example.test');
    expect(mail.subject).toBe('Reset your Corner Shop password');
    expect(mail.text).toContain('https://shop.example.test/setup/abc');
    expect(mail.text).toContain('within 30 minutes');
    expect(mail.text).toContain('If you did not ask for this');
  });
});
