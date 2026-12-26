import { describe, expect, it } from 'vitest';
import type { UpdateNotice } from '@/lib/release/notice';
import { OUTCOME_TEXT, updateView, type UpdateRequest } from '@/lib/release/update-view';

/**
 * What the top of Settings says about updating: the button only where the
 * install machine will answer it, why the last try failed, and no button where
 * a person has to go to the machine first.
 */

const NOW = new Date('2026-12-26T12:00:00Z');

const notice = (over: Partial<UpdateNotice> = {}): UpdateNotice => ({
  running: 'v1.2.0',
  latest: 'v1.3.0',
  available: true,
  canUpdate: true,
  lastCheckedAt: NOW,
  lastSucceededAt: NOW,
  checks: 'ok',
  ...over,
});

const request = (over: Partial<UpdateRequest> = {}): UpdateRequest => ({
  id: 1,
  requestedAt: NOW,
  fromVersion: 'v1.2.0',
  targetVersion: 'v1.3.0',
  status: 'failed',
  stage: 'downloading',
  outcome: 'download',
  finishedAt: NOW,
  ...over,
});

describe('the update card', () => {
  it('says nothing when the install is up to date', () => {
    expect(updateView(notice({ available: false }), null, NOW).kind).toBe('none');
  });

  it('offers the button only where the machine can carry it out', () => {
    expect(updateView(notice(), null, NOW)).toEqual({
      kind: 'offer',
      target: 'v1.3.0',
      running: 'v1.2.0',
      last: null,
    });
    expect(updateView(notice({ canUpdate: false }), null, NOW).kind).toBe('tell_installer');
  });

  it('shows an update under way whatever else is true', () => {
    for (const status of ['requested', 'running'] as const) {
      const view = updateView(
        notice({ running: 'v1.3.0', available: false }),
        request({ status, outcome: null, finishedAt: null }),
        NOW,
      );
      expect(view.kind).toBe('under_way');
    }
  });

  it.each(['download', 'backup', 'unchanged', 'rolled_back'] as const)(
    'lets the owner try again after %s, and says why',
    (outcome) => {
      expect(updateView(notice(), request({ outcome }), NOW)).toMatchObject({
        kind: 'offer',
        last: OUTCOME_TEXT[outcome],
      });
    },
  );

  it.each(['manual_step', 'needs_attention', 'interrupted'] as const)(
    'offers no button after %s, which needs someone at the machine',
    (outcome) => {
      expect(updateView(notice(), request({ outcome }), NOW)).toEqual({
        kind: 'stuck',
        target: 'v1.3.0',
        why: OUTCOME_TEXT[outcome],
      });
      // A newer release is a fresh start.
      expect(updateView(notice({ latest: 'v1.4.0' }), request({ outcome }), NOW)).toMatchObject({
        kind: 'offer',
        target: 'v1.4.0',
        last: null,
      });
      // Someone installed it by hand since.
      expect(
        updateView(notice({ running: 'v1.3.0', available: false }), request({ outcome }), NOW).kind,
      ).toBe('none');
    },
  );

  it('says a request nobody picked up was not started', () => {
    const view = updateView(notice(), request({ status: 'expired', outcome: null }), NOW);
    expect(view).toMatchObject({ kind: 'offer', last: expect.stringMatching(/was not started/) });
  });

  it('says an update went through, for a week', () => {
    const after = notice({ running: 'v1.3.0', available: false });
    const done = request({ status: 'done', outcome: null });
    expect(updateView(after, done, NOW)).toMatchObject({ kind: 'done', target: 'v1.3.0' });
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    expect(updateView(after, done, later).kind).toBe('none');
  });
});
