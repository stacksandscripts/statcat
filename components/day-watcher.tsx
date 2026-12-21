'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { todayIn } from '@/lib/reporting/today-in';

/** How often an open page checks the day, besides when it is looked at again. */
const CHECK_MS = 60_000;

/**
 * Draws the page again when the business's day changes while it is open.
 *
 * A page is drawn with the day it was opened on: date fields start at it, the
 * menu's "Record today" links to it, and the dashboard counts back from it. A
 * tablet left on the Stock page overnight went on offering yesterday, so the
 * first delivery of the morning was dated the day before.
 *
 * The page is refreshed in place, which keeps whatever is typed: a date field
 * nobody has touched moves on to the new day, and one that was chosen stays.
 * The check compares the day with the one this tab last saw, not the server's,
 * so a device whose clock is wrong refreshes once a day rather than over and
 * over.
 */
export function DayWatcher({ timeZone, dayEndsHour }: { timeZone: string; dayEndsHour: number }) {
  const router = useRouter();

  useEffect(() => {
    let seen = todayIn(timeZone, new Date(), dayEndsHour);
    const check = () => {
      const now = todayIn(timeZone, new Date(), dayEndsHour);
      if (now === seen) return;
      seen = now;
      router.refresh();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    const timer = window.setInterval(check, CHECK_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
      window.clearInterval(timer);
    };
  }, [timeZone, dayEndsHour, router]);

  return null;
}
