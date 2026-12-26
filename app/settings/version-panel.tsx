import { shopTime } from '@/lib/reporting/today';
import type { UpdateNotice } from '@/lib/release/notice';
import type { UpdateView } from '@/lib/release/update-view';
import { UpdateForm, UpdateProgress } from './update-forms';

const CHECK_BADGE: Record<UpdateNotice['checks'], string> = {
  ok: 'badge is-good',
  failing: 'badge is-warn',
  stale: 'badge is-warn',
  never: 'badge is-warn',
};

const CHECK_TEXT: Record<UpdateNotice['checks'], string> = {
  ok: 'Checked',
  failing: 'Check failing',
  stale: 'Not checked lately',
  never: 'Never checked',
};

function stamp(at: Date | null, timeZone: string): string {
  return at === null ? 'never' : shopTime(at, timeZone);
}

/**
 * Updating, at the top of Settings: a newer release and the button that
 * installs it, how an update is going, or how the last one went.
 */
export function UpdateCard({ view, timeZone }: { view: UpdateView; timeZone: string }) {
  switch (view.kind) {
    case 'none':
      return null;
    case 'done':
      return (
        <p className="notice" role="status">
          <strong>Statcat was updated to {view.target}</strong> on {shopTime(view.at, timeZone)}.
        </p>
      );
    case 'tell_installer':
      return (
        <p className="notice" role="status">
          <strong>Statcat {view.target} is available.</strong> This install runs {view.running}.
          Whoever looks after the install machine applies updates, and can switch on updating from
          this page.
        </p>
      );
    case 'stuck':
      return (
        <section className="panel update-card" aria-labelledby="settings-update">
          <header className="panel-head">
            <div>
              <h2 id="settings-update">The update to Statcat {view.target} did not go through</h2>
              <p className="muted small">{view.why}</p>
            </div>
          </header>
        </section>
      );
    case 'under_way':
      return (
        <UpdateProgress
          target={view.request.targetVersion}
          status={view.request.status}
          stage={view.request.stage}
          requestedAt={view.request.requestedAt.getTime()}
        />
      );
    case 'offer':
      return (
        <section className="panel update-card" aria-labelledby="settings-update">
          <header className="panel-head">
            <div>
              <h2 id="settings-update">Statcat {view.target} is available</h2>
              <p className="muted small">
                This install runs {view.running}. Updating takes a few minutes and backs up first.
              </p>
              {view.last ? (
                <p className="update-last small">
                  <strong>The last try did not go through.</strong> {view.last}
                </p>
              ) : null}
            </div>
            <UpdateForm target={view.target} running={view.running} again={view.last !== null} />
          </header>
        </section>
      );
  }
}

/** Which release this is, and what the daily check last found. */
export function VersionPanel({ notice, timeZone }: { notice: UpdateNotice; timeZone: string }) {
  let summary: string;
  if (notice.running === null) summary = 'A development build, not a published release.';
  else if (notice.available) summary = `Statcat ${notice.latest} is waiting to be installed.`;
  else if (notice.latest !== null) summary = 'This is the newest release.';
  else summary = 'No release check has succeeded yet.';

  return (
    <section className="panel" aria-labelledby="settings-version">
      <header className="panel-head">
        <div>
          <h2 id="settings-version">Statcat version</h2>
          <p className="muted small">
            The install checks for a newer release once a day. It never updates unless you ask.
          </p>
        </div>
      </header>
      <div className="panel-body">
        <dl className="detail-list">
          <div className="detail-row">
            <dt>Running</dt>
            <dd>
              <p>{notice.running ?? 'Development build'}</p>
              <p className="muted small">{summary}</p>
            </dd>
          </div>
          <div className="detail-row">
            <dt>
              Newest release{' '}
              <span className={CHECK_BADGE[notice.checks]}>{CHECK_TEXT[notice.checks]}</span>
            </dt>
            <dd>
              <p>{notice.latest ?? '—'}</p>
              <p className="muted small">
                Last check {stamp(notice.lastCheckedAt, timeZone)} · last success{' '}
                {stamp(notice.lastSucceededAt, timeZone)}
              </p>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
