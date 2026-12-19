import type { Pool } from 'pg';

/**
 * Ends a pool and waits until every one of its connections has closed.
 *
 * `pool.end()` resolves as soon as the pool has let go of its clients, while
 * each client is still saying goodbye to the server. A database dropped or
 * terminated in that gap kills those backends, and the server's "terminating
 * connection" reaches a client that is ending but not yet ended. The pool's
 * idle listener passes it on as a pool "error", and with nobody listening it
 * is thrown as an uncaught exception. A DROP DATABASE without FORCE in the
 * same gap fails instead, because the backends are still there.
 *
 * The pool emits "remove" for a client only once its socket has closed, so
 * waiting for one "remove" per client means nothing is left to interrupt.
 *
 * Erasable TypeScript with no path aliases, so the end-to-end suite can load
 * it as well as the app and the integration suite.
 */
export async function endPool(pool: Pool): Promise<void> {
  let open = pool.totalCount;
  const closed = new Promise<void>((resolve) => {
    if (open === 0) return resolve();
    pool.on('remove', () => {
      open -= 1;
      if (open === 0) resolve();
    });
  });
  await pool.end();
  await closed;
}
