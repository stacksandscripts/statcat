import type { ReactNode } from 'react';
import { MoneyText } from './money';
import type { Delta as DeltaValue } from '@/lib/reporting/compare';
import { Delta } from './delta';
import { Sparkline } from './sparkline';

/**
 * A single figure with its label, and optionally what it is doing.
 *
 * `lead` marks the one or two numbers a reader should land on first; the rest
 * are context. A lead figure is set larger, never in a colour of its own: the
 * colour of a figure says what it means, not where it sits. A negative value
 * is coloured, because a negative net is the one thing on this page nobody
 * should have to read twice to notice, and so is money past its due date
 * (`late`), in the red the age strip under it uses.
 *
 * `delta` and `spark` are what make this a dashboard rather than a receipt: the
 * figure says what happened, the chip says whether that is better than last
 * time, and the sparkline says whether it got there steadily or in one jump.
 */
export function Stat({
  label,
  cents,
  value,
  note,
  lead = false,
  late = false,
  delta,
  deltaLabel,
  upIsGood = true,
  spark,
  sparkTone,
  extra,
}: {
  label: string;
  // `exactOptionalPropertyTypes` is on, so a prop passed as explicitly
  // undefined has to be allowed in the type, not merely omitted.
  cents?: number | undefined;
  value?: string | undefined;
  note?: string | undefined;
  lead?: boolean | undefined;
  /** Money past its due date: red when there is any. */
  late?: boolean | undefined;
  delta?: DeltaValue | undefined;
  deltaLabel?: string | undefined;
  upIsGood?: boolean | undefined;
  spark?: number[] | undefined;
  sparkTone?: 'accent' | 'series-2' | 'series-3' | undefined;
  /** A small drawing under the figure, such as a mark for each day. */
  extra?: ReactNode | undefined;
}) {
  const shown = cents !== undefined ? <MoneyText cents={cents} /> : (value ?? '—');
  const negative = cents !== undefined && cents < 0;
  // A zero is quiet, as it is in the tables: nothing happened here.
  const tone = negative
    ? ' is-negative'
    : cents === 0
      ? ' is-zero'
      : late && (cents ?? 0) > 0
        ? ' is-late'
        : '';

  return (
    <div className={lead ? 'stat stat-lead' : 'stat'}>
      <div className="stat-head">
        <span className="stat-label">{label}</span>
        {delta ? (
          <Delta delta={delta} upIsGood={upIsGood} label={deltaLabel ?? 'the previous period'} />
        ) : null}
      </div>

      <span className={`stat-value${tone}`}>{shown}</span>
      {extra}
      {note ? <span className="stat-note">{note}</span> : null}

      {spark && spark.length > 1 ? (
        <span className="stat-spark">
          <Sparkline values={spark} tone={sparkTone} label={`${label} over the period`} />
        </span>
      ) : null}
    </div>
  );
}
