import Link from 'next/link';
import { formatCents, type MoneyFormat } from '@/lib/money';
import { compare } from '@/lib/reporting/compare';
import { formatShortDay } from '@/lib/reporting/days';
import type { TodayGlance } from '@/lib/reporting/rail';
import { Delta } from './delta';

const SHORT_WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** "Sat", for "vs last Sat". */
function shortWeekday(date: string): string {
  return SHORT_WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
}

/**
 * Today at a glance, at the top of the menu: what the shop has taken so far
 * against the same day last week, and whether the till has been checked.
 *
 * It is one tap from today's page, and the till line from its till check, so
 * the card is a way in as much as a figure. It reads only the shop the page is
 * showing, as everything else in the shell does.
 */
export function RailToday({ glance, format }: { glance: TodayGlance; format: MoneyFormat }) {
  const day = `/days/${glance.today}`;
  const weekday = shortWeekday(glance.lastWeek);
  const recorded = glance.takingsCents !== 0;
  const before = glance.lastWeekCents !== 0;
  return (
    // Not a labelled region: one named "Today" answered every search for a
    // field labelled "To" on the page.
    <section className="rail-today">
      <div className="rail-today-head">
        <h2 className="rail-today-title">
          <span className="rail-today-live" aria-hidden="true" />
          Today
        </h2>
        <span className="rail-today-date">{formatShortDay(glance.today)}</span>
      </div>
      <Link href={day} className="rail-today-figure">
        <span className="visually-hidden">Taken today: </span>
        {recorded ? formatCents(glance.takingsCents, format) : 'Nothing yet'}
      </Link>
      <p className="rail-today-compare">
        {recorded && before ? (
          <Delta
            delta={compare(glance.takingsCents, glance.lastWeekCents)}
            label={`last ${weekday}`}
          />
        ) : null}
        <span>
          {before
            ? `${formatCents(glance.lastWeekCents, format)} last ${weekday}`
            : `Nothing taken last ${weekday}`}
        </span>
      </p>
      <Link
        href={`${day}#till-check`}
        className="rail-today-till"
        data-checked={glance.tillChecked ? 'true' : undefined}
      >
        <span className="rail-today-till-mark" aria-hidden="true" />
        {glance.tillChecked ? 'Till checked' : 'Till not checked yet'}
      </Link>
    </section>
  );
}
