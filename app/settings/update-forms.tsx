'use client';

import { useActionState, useEffect, useState } from 'react';
import { ConfirmAction } from '@/components/confirm-action';
import { Feedback } from '@/components/feedback';
import {
  SLOW_START_MS,
  UPDATE_STEPS,
  type UpdateStage,
  type UpdateStatus,
} from '@/lib/release/update-view';
import { requestUpdateAction, type SettingsFormState } from './actions';

const EMPTY: SettingsFormState = {};

/** The Update button. It asks first, because everyone is cut off for a moment. */
export function UpdateForm({
  target,
  running,
  again,
}: {
  target: string;
  running: string;
  again: boolean;
}) {
  const [state, action, pending] = useActionState(requestUpdateAction, EMPTY);
  return (
    <div className="update-form">
      <ConfirmAction
        trigger={again ? 'Try again' : 'Update now'}
        triggerClassName="is-main"
        title={`Update to Statcat ${target}?`}
        confirm={`Update to ${target}`}
        cancel="Not now"
        action={action}
        pending={pending}
        tone="plain"
        formLabel="Update Statcat"
        fields={<input type="hidden" name="target" value={target} />}
      >
        <p>
          Statcat checks the new version is genuine, backs up the books, then installs it. It takes
          a few minutes.
        </p>
        <p>
          <strong>Near the end Statcat closes for a minute or two, for everyone.</strong> Ask anyone
          recording something to save it first.
        </p>
        <p>
          If the new version does not start, Statcat goes back to {running}, or tells you who to
          ask.
        </p>
      </ConfirmAction>
      <Feedback state={state} />
    </div>
  );
}

/** How often the page asks how the update is going. */
const ASK_MS = 4_000;

interface Progress {
  readonly status: UpdateStatus | null;
  readonly stage: UpdateStage | null;
}

/**
 * An update under way. It asks the server how it is going, takes no answer to
 * mean the restart, and opens the page afresh when it is over: by then the new
 * version may be the one answering, and this page belongs to the old one.
 */
export function UpdateProgress({
  target,
  status,
  stage,
  requestedAt,
}: {
  target: string;
  status: UpdateStatus;
  stage: UpdateStage | null;
  requestedAt: number;
}) {
  const [progress, setProgress] = useState<Progress>({ status, stage });
  const [away, setAway] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let over = false;
    const ask = async () => {
      let next: Progress;
      try {
        const answer = await fetch('/api/update', {
          cache: 'no-store',
          signal: AbortSignal.timeout(ASK_MS),
        });
        // Signed out meanwhile: the page itself knows where to send them.
        if (answer.status === 401 || answer.status === 403) {
          if (!over) window.location.reload();
          return;
        }
        if (!answer.ok) throw new Error(String(answer.status));
        next = (await answer.json()) as Progress;
      } catch {
        if (!over) setAway(true);
        return;
      }
      if (over) return;
      if (next.status !== 'requested' && next.status !== 'running') {
        over = true;
        window.location.reload();
        return;
      }
      setAway(false);
      setProgress(next);
      setSlow(next.status === 'requested' && Date.now() - requestedAt > SLOW_START_MS);
    };
    void ask();
    const timer = window.setInterval(() => void ask(), ASK_MS);
    return () => {
      over = true;
      window.clearInterval(timer);
    };
  }, [requestedAt]);

  const at = UPDATE_STEPS.findIndex((step) => step.stage === progress.stage);
  let line: string;
  if (away && progress.stage === 'installing')
    line = 'Statcat is restarting. This page comes back by itself.';
  else if (away) line = 'Statcat is not answering just now. This page keeps trying.';
  else if (slow)
    line =
      'The install machine has not started it yet. If it does not within ten minutes, nothing happens and you can ask again.';
  else if (progress.status === 'requested') line = 'Waiting for the install machine to start.';
  else if (progress.stage === 'installing')
    line = 'Statcat closes for a minute or two now. This page comes back by itself.';
  else line = 'You can go on working until the last step.';

  return (
    <section className="panel update-card" aria-labelledby="settings-update">
      <header className="panel-head">
        <div>
          <h2 id="settings-update">Updating to Statcat {target}</h2>
          <p className="muted small" role="status">
            {line}
          </p>
        </div>
      </header>
      <div className="panel-body">
        <ol className="update-steps">
          {UPDATE_STEPS.map((step, index) => {
            const state = index < at ? 'done' : index === at ? 'now' : 'next';
            return (
              <li
                key={step.stage}
                data-state={state}
                {...(state === 'now' ? { 'aria-current': 'step' as const } : {})}
              >
                {step.label}
                {state === 'done' ? <span className="visually-hidden"> (done)</span> : null}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
