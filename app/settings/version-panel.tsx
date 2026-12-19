import { shopTime } from '@/lib/reporting/today';
import type { UpdateNotice } from '@/lib/release/notice';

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

/** The line at the top of Settings when a newer release is waiting. */
export function UpdateAvailable({ notice }: { notice: UpdateNotice }) {
  if (!notice.available) return null;
  return (
    <p className="notice" role="status">
      <strong>Statcat {notice.latest} is available.</strong> This install runs {notice.running}.
      Your installer applies updates; nothing changes until they do.
    </p>
  );
}

/** Which release this is, and what the weekly check last found. */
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
            The install checks for a newer release once a week. It never updates itself.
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
