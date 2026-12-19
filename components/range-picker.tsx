import Link from 'next/link';
import { RangeMenu } from '@/components/range-menu';
import { formatDay, formatSpan, spanName } from '@/lib/reporting/days';
import { neighbours, type Preset } from '@/lib/reporting/range';

export interface RangeGrouping {
  /** The grouping the page is showing. */
  value: string;
  options: readonly { value: string; label: string }[];
  /** True where a quick range brings its own grouping (Reports). */
  followsPreset?: boolean;
}

/**
 * The one range picker, for every page that shows a span of days.
 *
 * It reads as a line: an arrow to the same span earlier, the range in words
 * with its dates, an arrow to the same span later. The range opens a panel
 * with the quick ranges on one side and the exact dates on the other.
 *
 * Everything is a link or a GET form, so a range is an address that can be
 * bookmarked, and the page works before its scripts load.
 */
export function RangePicker({
  action,
  label,
  range,
  today,
  presets,
  current,
  firstRecorded,
  grouping,
  keep,
}: {
  /** The page's own path, which the form and every link lead back to. */
  action: string;
  /** The form's name: "Report range". */
  label: string;
  range: { from: string; to: string };
  today: string;
  presets: readonly Preset[];
  /** Every quick range the range shown is (see matchingPresets). */
  current: readonly string[];
  firstRecorded?: string | null;
  grouping?: RangeGrouping;
  /** Other parts of the address a new range must not drop, such as a filter. */
  keep?: Readonly<Record<string, string>>;
}) {
  const kept = Object.entries(keep ?? {});
  const href = (from: string, to: string, group = grouping?.value) => {
    const query = new URLSearchParams({ from, to });
    if (group !== undefined) query.set('group', group);
    for (const [name, value] of kept) query.set(name, value);
    return `${action}?${query.toString()}`;
  };

  // When several quick ranges are the same days, the last of them: "All time"
  // rather than "Month to date" on the 1st.
  const chosen = [...presets].reverse().find((preset) => current.includes(preset.key));
  const name = chosen?.label ?? spanName(range.from, range.to) ?? 'Custom range';
  const dates = range.from === range.to ? formatDay(range.from) : formatSpan(range.from, range.to);
  const { earlier, later } = neighbours(range, today, firstRecorded);

  const step = (to: { from: string; to: string } | null, word: 'Earlier' | 'Later') => {
    const arrow = (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={word === 'Earlier' ? 'm14.5 6-6 6 6 6' : 'm9.5 6 6 6-6 6'} />
      </svg>
    );
    return to ? (
      <Link
        href={href(to.from, to.to)}
        className="range-step"
        aria-label={`${word}: ${formatSpan(to.from, to.to)}`}
        title={formatSpan(to.from, to.to)}
        prefetch={false}
      >
        {arrow}
      </Link>
    ) : (
      <span className="range-step" aria-disabled="true">
        {arrow}
      </span>
    );
  };

  return (
    <div className="range-picker" role="group" aria-label="Date range">
      {step(earlier, 'Earlier')}
      <RangeMenu
        shown={`${range.from}|${range.to}|${grouping?.value ?? ''}`}
        summary={
          <summary className="range-trigger">
            <svg className="range-trigger-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4.5 9.5h15M8 3.5v3M16 3.5v3M6 5.5h12a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V7A1.5 1.5 0 0 1 6 5.5Z" />
            </svg>
            <span className="range-trigger-name">{name}</span>
            {name === dates ? null : (
              <span className="range-trigger-dates">
                <time dateTime={range.from}>{dates}</time>
              </span>
            )}
            <svg className="range-trigger-chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
        }
      >
        <div className="range-panel">
          <nav className="range-presets" aria-label="Quick ranges">
            {presets.map((preset) => (
              <Link
                key={preset.key}
                href={href(
                  preset.from,
                  preset.to,
                  grouping?.followsPreset ? preset.grouping : grouping?.value,
                )}
                aria-current={current.includes(preset.key) ? 'true' : undefined}
              >
                <span>{preset.label}</span>
                <span className="range-preset-dates">
                  {preset.from === preset.to
                    ? formatDay(preset.from)
                    : formatSpan(preset.from, preset.to)}
                </span>
              </Link>
            ))}
          </nav>
          <form
            method="get"
            action={action}
            className="range-custom"
            aria-label={label}
            key={`${range.from}|${range.to}|${grouping?.value ?? ''}`}
          >
            <p className="range-custom-title">Exact dates</p>
            {kept.map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <div className="field">
              <label htmlFor="from">From</label>
              <input id="from" name="from" type="date" defaultValue={range.from} />
            </div>
            <div className="field">
              <label htmlFor="to">To</label>
              <input id="to" name="to" type="date" defaultValue={range.to} />
            </div>
            {grouping ? (
              <div className="field">
                <label htmlFor="group">Group by</label>
                <select id="group" name="group" defaultValue={grouping.value}>
                  {grouping.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <button type="submit">Apply</button>
          </form>
        </div>
      </RangeMenu>
      {step(later, 'Later')}
    </div>
  );
}
