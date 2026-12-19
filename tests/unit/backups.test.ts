import { describe, expect, it } from 'vitest';
import { healthOf, worstHealth, type RepositoryStatus } from '../../lib/reporting/backups.ts';

describe('healthOf', () => {
  it('is current within the weekly schedule', () => {
    expect(healthOf(0, 0)).toBe('ok');
    expect(healthOf(24 * 7, 0)).toBe('ok');
  });

  it('goes stale once a weekly run has plainly been missed', () => {
    expect(healthOf(24 * 9, 0)).toBe('stale');
  });

  it('escalates when a second run has been missed', () => {
    expect(healthOf(24 * 16, 0)).toBe('overdue');
  });

  it('reports never rather than pretending a missing backup is merely old', () => {
    // The distinction that matters: "no backup for 400 hours" and "there has
    // never been one" call for different actions.
    expect(healthOf(null, 0)).toBe('never');
  });

  it('treats a failure after a good backup as the loudest state', () => {
    // The stored copy is intact but has stopped being renewed, which is worse
    // than merely being a few days old.
    expect(healthOf(1, 1)).toBe('failing');
    expect(healthOf(24 * 20, 3)).toBe('failing');
  });
});

describe('worstHealth', () => {
  const at = (health: RepositoryStatus['health']): RepositoryStatus => ({
    repo: 1,
    label: 'test',
    health,
    hoursSinceSuccess: 0,
    lastSuccessAt: null,
    lastAttemptAt: null,
    lastAttemptStatus: null,
    lastDetail: null,
    sizeBytes: null,
    failuresSinceSuccess: 0,
  });

  it('reports ok only when every repository is ok', () => {
    expect(worstHealth([at('ok'), at('ok')])).toBe('ok');
  });

  it('is dragged down by the worst repository', () => {
    // One good copy is not a reason to report that all is well.
    expect(worstHealth([at('ok'), at('failing')])).toBe('failing');
    expect(worstHealth([at('ok'), at('never')])).toBe('never');
    expect(worstHealth([at('stale'), at('overdue')])).toBe('overdue');
  });

  it('has an answer for no repositories at all', () => {
    expect(worstHealth([])).toBe('ok');
  });
});
