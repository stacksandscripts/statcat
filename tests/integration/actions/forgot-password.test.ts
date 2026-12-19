import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import type { OutgoingMail } from '@/lib/mail/send';
import { closeDatabase } from '@/lib/db/client';
import { form, reset } from '../../unit/actions/harness';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));

// The mail goes after the response; here "after" is held until the test runs it,
// and the sender is a stand-in that keeps what it was given.
const outbox = vi.hoisted(() => ({
  later: [] as (() => Promise<void>)[],
  sent: [] as OutgoingMail[],
  fail: false,
}));
vi.mock('next/server', () => ({
  after: (work: () => Promise<void>) => {
    outbox.later.push(work);
  },
}));
vi.mock('@/lib/mail/send', () => ({
  smtpSender: async (mail: OutgoingMail) => {
    if (outbox.fail) throw new Error('connection refused');
    outbox.sent.push(mail);
  },
}));

const actions = await import('@/app/login/forgot/actions');

/**
 * "Forgot your password?" (app/login/forgot/actions.ts) against the real
 * database: an active account is sent a link at the dashboard's own address,
 * a stranger gets the same answer and nothing is sent, and a dashboard that
 * cannot send mail says so. Mail is a stand-in; every address is invented.
 */

const here = scene('Forgot Actions');
const MAIL_ENV = {
  SMTP_HOST: 'mail.example.test',
  SMTP_FROM: 'dashboard@example.test',
  APP_BASE_URL: 'https://statcat.example.test',
} as const;
const saved: Record<string, string | undefined> = {};

async function drain(): Promise<void> {
  for (const work of outbox.later.splice(0)) await work();
}

async function resetIssued(id: string): Promise<boolean> {
  const { rows } = await here.owner.query<{ issued: boolean }>(
    'SELECT setup_token_hash IS NOT NULL AS issued FROM app_users WHERE id = $1',
    [id],
  );
  return rows[0]!.issued;
}

beforeAll(() => {
  for (const [key, value] of Object.entries(MAIL_ENV)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  here.later(() =>
    withoutTriggers(here.owner, 'auth_events', () =>
      here.owner.query(`DELETE FROM auth_events WHERE email_attempted LIKE '%@authtest.local'`),
    ),
  );
});

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  outbox.later = [];
  outbox.sent = [];
  outbox.fail = false;
});

afterEach(() => vi.restoreAllMocks());

describe('forgotAction', () => {
  it('emails an active account a link at the dashboard’s own address', async () => {
    const user = await here.account('member', `${randomBytes(12).toString('base64url')}-Qz7`);
    expect(
      await actions.forgotAction({}, form({ email: `  ${user.email.toUpperCase()} ` })),
    ).toEqual({ sent: true });
    expect(await resetIssued(user.id)).toBe(true);
    expect(outbox.sent).toEqual([]);

    await drain();
    expect(outbox.sent).toHaveLength(1);
    expect(outbox.sent[0]!.to).toBe(user.email);
    expect(outbox.sent[0]!.text).toContain('https://statcat.example.test/');
  });

  it('answers a stranger the same way, and sends nothing', async () => {
    expect(await actions.forgotAction({}, form({ email: 'nobody@authtest.local' }))).toEqual({
      sent: true,
    });
    await drain();
    expect(outbox.sent).toEqual([]);
  });

  it('sends nothing to an account with no password yet', async () => {
    const invited = await here.account('member');
    expect(await actions.forgotAction({}, form({ email: invited.email }))).toEqual({ sent: true });
    expect(await resetIssued(invited.id)).toBe(false);
    await drain();
    expect(outbox.sent).toEqual([]);
  });

  it('logs a failed send without the address or the link', async () => {
    const user = await here.account('member', `${randomBytes(12).toString('base64url')}-Qz7`);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    outbox.fail = true;
    await actions.forgotAction({}, form({ email: user.email }));
    await drain();

    expect(logged).toHaveBeenCalledTimes(1);
    const line = logged.mock.calls[0]!.join(' ');
    expect(line).toMatch(/could not be sent: connection refused/);
    expect(line).not.toContain(user.email);
    expect(line).not.toContain('statcat.example.test');
  });

  it('asks for an address, and answers one too long to be real as if it were sent', async () => {
    expect(await actions.forgotAction({}, form({ email: '   ' }))).toEqual({
      error: 'Enter your email address.',
    });
    expect(await actions.forgotAction({}, form({ email: `${'a'.repeat(320)}@x.test` }))).toEqual({
      sent: true,
    });
    expect(outbox.later).toEqual([]);
  });

  it('tells people to ask the owner when this dashboard cannot send mail', async () => {
    const host = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    try {
      expect(await actions.forgotAction({}, form({ email: 'someone@authtest.local' }))).toEqual({
        error:
          'Email is not set up here, so a reset link cannot be sent. Ask the owner or an administrator to reset your password.',
      });
    } finally {
      process.env.SMTP_HOST = host;
    }
  });
});
