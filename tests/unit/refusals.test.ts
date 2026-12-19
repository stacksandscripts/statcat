import { describe, expect, it } from 'vitest';
import { refusal, whoCan } from '@/lib/auth/refusals';
import { downloadBadRequest, downloadNotFound, downloadRefused } from '@/lib/auth/download';
import { editConflict } from '@/lib/revenue/errors';
import { busyLabel } from '@/components/confirm-action';

/**
 * The wording review (2026-12-18): a refusal says who can, and that nothing
 * was saved, instead of "You are not allowed to…"; an edit conflict is one
 * sentence; a download link answers in words; a dialog's busy button keeps
 * its verb.
 */
describe('refusal', () => {
  it('names who holds the capability, from the role table', () => {
    expect(whoCan('revenue:write')).toBe('everyone');
    expect(whoCan('credit:write_off')).toBe('admin');
    expect(whoCan('settings:edit')).toBe('owner');
  });

  it('says the person is signed out, whatever was refused', () => {
    expect(refusal({ status: 401 }, 'settings:edit', 'change the settings')).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
  });

  it('says who can, and that nothing was saved', () => {
    expect(refusal({ status: 403 }, 'credit:write_off', 'write off debts')).toBe(
      'Only an administrator or the owner can write off debts, so nothing was saved.',
    );
    expect(refusal({ status: 403 }, 'shops:manage', 'add shops')).toBe(
      'Only the owner can add shops, so nothing was saved.',
    );
  });

  it('points an account held back from something every role may do to Account', () => {
    expect(refusal({ status: 403 }, 'revenue:write', 'record bills')).toMatch(
      /^Your account cannot record bills right now, so nothing was saved\. Open Account/,
    );
  });
});

describe('editConflict', () => {
  it('is one sentence, naming only the thing', () => {
    expect(editConflict('bill')).toBe(
      'Someone else changed this bill while you had it open, so nothing was saved. Reload the page to see their version, then make your change again.',
    );
  });
});

describe('download links', () => {
  const request = new Request(
    'http://127.0.0.1:3101/api/reports/pdf?from=2090-01-01&to=2090-01-31',
  );

  it('send someone signed out to sign in, and back to the same file', () => {
    const response = downloadRefused(request, 401);
    expect(response.status).toBe(303);
    // Relative, so it holds behind Tailscale Serve.
    expect(response.headers.get('location')).toBe(
      `/login?next=${encodeURIComponent('/api/reports/pdf?from=2090-01-01&to=2090-01-31')}`,
    );
  });

  it('say in words when the role cannot have it, not as JSON', async () => {
    const response = downloadRefused(request, 403);
    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await response.text()).toBe(
      'Your role cannot download this. Ask an administrator or the owner for it.',
    );
    expect(await downloadNotFound('export').text()).toMatch(/^That export was not found\./);
    expect(await downloadBadRequest('Choose a buyer.').text()).toBe('Choose a buyer.');
  });
});

describe('busyLabel', () => {
  it('keeps the verb of the button that goes ahead', () => {
    expect(busyLabel('Retire Mill Lane')).toBe('Retiring…');
    expect(busyLabel('Revoke key')).toBe('Revoking…');
    expect(busyLabel('Merge into North')).toBe('Merging…');
    expect(busyLabel('Something new')).toBe('Working…');
  });
});
