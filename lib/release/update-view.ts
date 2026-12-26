/**
 * What the top of Settings says about updating, from the release check and the
 * last update the owner asked for. No database here, so the page, the tests
 * and the browser can all read it.
 */
import { compareVersions } from './version';
import type { UpdateNotice } from './notice';

export type UpdateStatus = 'requested' | 'running' | 'done' | 'failed' | 'expired';
export type UpdateStage = 'downloading' | 'backing_up' | 'installing';
export type UpdateOutcome =
  | 'download'
  | 'manual_step'
  | 'backup'
  | 'unchanged'
  | 'rolled_back'
  | 'needs_attention'
  | 'interrupted';

export interface UpdateRequest {
  readonly id: number;
  readonly requestedAt: Date;
  readonly fromVersion: string;
  readonly targetVersion: string;
  readonly status: UpdateStatus;
  readonly stage: UpdateStage | null;
  readonly outcome: UpdateOutcome | null;
  readonly finishedAt: Date | null;
}

/** The steps an update goes through, in order, as the page lists them. */
export const UPDATE_STEPS: readonly { readonly stage: UpdateStage; readonly label: string }[] = [
  { stage: 'downloading', label: 'Download and check it' },
  { stage: 'backing_up', label: 'Back up the books' },
  { stage: 'installing', label: 'Install and restart' },
];

/** ops/updater looks every twenty seconds, so by now it should have started. */
export const SLOW_START_MS = 2 * 60_000;

/** How long Settings goes on saying an update went through. */
const SAY_DONE_FOR_MS = 7 * 86_400_000;

/** Why an update did not go through, and what to do about it. */
export const OUTCOME_TEXT: Record<UpdateOutcome, string> = {
  download:
    'It could not be downloaded, or did not pass its checks. Nothing changed. Check the internet connection, then try again.',
  manual_step:
    'It needs a step done on the install machine itself. Nothing changed. Ask whoever looks after the machine to install it.',
  backup:
    'The backup that runs first failed, so it was not installed. Nothing changed. The Backups page shows what is wrong.',
  unchanged: 'It stopped before anything changed. You can try again.',
  rolled_back:
    'It did not start properly, so the version before was put back. Nothing you recorded is affected.',
  needs_attention:
    'It stopped part of the way through. Ask whoever looks after the install machine to check it before anyone records more.',
  interrupted:
    'It was cut off while it was being installed, most likely because the machine restarted. Ask whoever looks after the install machine to check it.',
};

/** After these someone has to go to the machine first; asking again won't help. */
const NEEDS_SOMEONE: readonly UpdateOutcome[] = ['manual_step', 'needs_attention', 'interrupted'];

export type UpdateView =
  | { readonly kind: 'none' }
  /** A newer release, which this page cannot install. */
  | { readonly kind: 'tell_installer'; readonly target: string; readonly running: string }
  /** A newer release, and the button. `last` is why the last try failed. */
  | {
      readonly kind: 'offer';
      readonly target: string;
      readonly running: string;
      readonly last: string | null;
    }
  | { readonly kind: 'under_way'; readonly request: UpdateRequest }
  | { readonly kind: 'stuck'; readonly target: string; readonly why: string }
  | { readonly kind: 'done'; readonly target: string; readonly at: Date };

export function updateView(
  notice: UpdateNotice,
  request: UpdateRequest | null,
  now: Date = new Date(),
): UpdateView {
  const { running } = notice;
  if (request?.status === 'requested' || request?.status === 'running') {
    return { kind: 'under_way', request };
  }
  if (notice.available && running !== null && notice.latest !== null) {
    const target = notice.latest;
    // Only a failure of this same release has anything to say about it.
    const last = request?.targetVersion === target ? request : null;
    if (last?.status === 'failed' && last.outcome && NEEDS_SOMEONE.includes(last.outcome)) {
      return { kind: 'stuck', target, why: OUTCOME_TEXT[last.outcome] };
    }
    if (!notice.canUpdate) return { kind: 'tell_installer', target, running };
    let why: string | null = null;
    if (last?.status === 'failed' && last.outcome) why = OUTCOME_TEXT[last.outcome];
    if (last?.status === 'expired') {
      why = 'The install machine did not pick it up in time, so it was not started.';
    }
    return { kind: 'offer', target, running, last: why };
  }
  if (
    request?.status === 'done' &&
    request.finishedAt !== null &&
    running !== null &&
    compareVersions(running, request.targetVersion) === 0 &&
    now.getTime() - request.finishedAt.getTime() < SAY_DONE_FOR_MS
  ) {
    return { kind: 'done', target: request.targetVersion, at: request.finishedAt };
  }
  return { kind: 'none' };
}
