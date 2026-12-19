import Link from 'next/link';
import { formatCents, type MoneyFormat } from '@/lib/money';
import { compare } from '@/lib/reporting/compare';
import { formatShortDay } from '@/lib/reporting/days';
import type { DayGlance } from '@/lib/reporting/rail';
import { Delta } from './delta';

const SHORT_WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** "Fri", for "the Fri before". */
function shortWeekday(date: string): string {
  return SHORT_WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
}

/**
 * Yesterday at a glance, at the top of the menu: what the shop took against
 * the same day the week before, and whether its till was checked.
 *
 * Yesterday, not today: a shop that records once at closing has nothing for
 * today until the day is over, and a card that says so all day tells nobody
 * anything. It is one tap from that day's page, and the till line from its
 * till check, so the card is a way in as much as a figure. It reads only the
 * shop the page is showing, as everything else in the shell does.
 */
export function RailDay({ glance, format }: { glance: DayGlance; format: MoneyFormat }) {
  const day = `/days/${glance.day}`;
  const weekday = shortWeekday(glance.weekBefore);
  const recorded = glance.takingsCents !== 0;
  const before = glance.weekBeforeCents !== 0;
  // The till asks for attention only once there are takings to check it
  // against; until then the line is there, and quiet.
  const till = glance.tillChecked ? 'checked' : recorded ? 'due' : 'idle';
  return (
    // Not a labelled region: one named for the day answered every search for
    // a field by its label on the page.
    <section className="rail-day">
      <div className="rail-day-head">
        <h2 className="rail-day-title">Yesterday</h2>
        <span className="rail-day-date">{formatShortDay(glance.day)}</span>
      </div>
      <Link href={day} className="rail-day-figure">
        <span className="visually-hidden">Taken yesterday: </span>
        {recorded ? formatCents(glance.takingsCents, format) : 'Nothing recorded'}
      </Link>
      <p className="rail-day-compare">
        {recorded && before ? (
          <Delta
            delta={compare(glance.takingsCents, glance.weekBeforeCents)}
            label={`the ${weekday} before`}
          />
        ) : null}
        <span>
          {before
            ? `${formatCents(glance.weekBeforeCents, format)} the ${weekday} before`
            : `Nothing taken the ${weekday} before`}
        </span>
      </p>
      <Link href={`${day}#till-check`} className="rail-day-till" data-till={till}>
        <span className="rail-day-till-mark" aria-hidden="true" />
        {glance.tillChecked ? 'Till checked' : 'Till not checked'}
      </Link>
    </section>
  );
}
