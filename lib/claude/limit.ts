/**
 * How often one key may call: a sliding minute, kept in this process.
 *
 * The Claude service is one process per install, so memory is enough; a
 * restart forgets, which only ever lets a key call sooner. It bounds a
 * runaway loop, not a determined attacker, who is already held back by the
 * tailnet ACL and the key.
 */

export const CALLS_PER_MINUTE = 60;
const WINDOW_MS = 60_000;

export class CallLimiter {
  private readonly calls = new Map<number, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit = CALLS_PER_MINUTE, windowMs = WINDOW_MS) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Counts a call and says whether it may go ahead. */
  take(keyId: number, now: number = Date.now()): boolean {
    const recent = (this.calls.get(keyId) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.limit) {
      this.calls.set(keyId, recent);
      return false;
    }
    recent.push(now);
    this.calls.set(keyId, recent);
    return true;
  }
}
