/**
 * Asking the install machine to update (migration 0055).
 *
 * The app only adds a request; ops/updater, on the machine, carries it out and
 * writes how it went. The database takes one only from the owner, only where
 * the updater runs, and only for the newest release the machine found.
 */
import type { Principal } from '@/lib/auth/authorize';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { getUpdateNotice } from './notice';
import { updateView, type UpdateRequest } from './update-view';

export class UpdateRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateRefusedError';
  }
}

/** The last update asked for in the app, however it went. */
export async function getUpdateRequest(): Promise<UpdateRequest | null> {
  const { rows } = await getPool().query<UpdateRequest>(
    `SELECT id::int, requested_at AS "requestedAt", from_version AS "fromVersion",
            target_version AS "targetVersion", status, stage, outcome,
            finished_at AS "finishedAt"
       FROM update_requests ORDER BY id DESC LIMIT 1`,
  );
  return rows[0] ?? null;
}

const OUT_OF_DATE = 'This page is out of date, so nothing was started. Reload it and try again.';

/** Asks for `target`, the release the page offered. */
export async function requestUpdate(principal: Principal, target: string): Promise<void> {
  const [notice, last] = await Promise.all([getUpdateNotice(), getUpdateRequest()]);
  const view = updateView(notice, last);
  if (view.kind === 'under_way') {
    throw new UpdateRefusedError('An update is already under way.');
  }
  if (view.kind !== 'offer' || view.target !== target) throw new UpdateRefusedError(OUT_OF_DATE);
  try {
    await withActor(principal, (client) =>
      client.query(
        `INSERT INTO update_requests (requested_by, from_version, target_version)
         VALUES ($1, $2, $3)`,
        [principal.id, view.running, target],
      ),
    );
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'SC095') throw new UpdateRefusedError('Only the owner can update Statcat.');
    if (code === 'SC096') throw new UpdateRefusedError(OUT_OF_DATE);
    if (code === '23505') throw new UpdateRefusedError('An update is already under way.');
    throw error;
  }
}
