import { formatNearDay } from '@/lib/reporting/days';

/**
 * A calendar day written for a person ("Mon 2 Nov"), with the year only when
 * it is not this one. The ISO date stays on the element, for machines and for
 * the specs.
 */
export function Day({ date, today }: { date: string; today: string }) {
  return (
    <time dateTime={date} className="nowrap">
      {formatNearDay(date, today)}
    </time>
  );
}
