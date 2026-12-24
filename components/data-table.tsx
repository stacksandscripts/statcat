import { isValidElement, type ReactNode } from 'react';

/**
 * A table that becomes a list of cards on a phone.
 *
 * Six columns of figures technically scroll sideways on a narrow screen, but
 * nobody reads a ledger that way. Below 640px each row is restacked, with every
 * value labelled by its column, and the first cell reads as the row's heading.
 *
 * The labels come from `data-label` attributes rendered here rather than from
 * duplicated markup, so the desktop and phone views can never disagree.
 *
 * A table that grows with a date range can be given a `ledger` instead, which
 * on a phone replaces the cards with one line per row (see Ledger below).
 *
 * Every other table is a list of slips on a phone (see SlipRole below): the
 * row's name with its one figure opposite, the rest on a quiet line under
 * them, and what can be done with it across the foot. The layout is CSS over
 * the same cells ("Slips" in app/globals.css), told apart by `data-slip`.
 */

/**
 * Where a column sits on a phone's slip. A column that says nothing is given
 * one: the last numeric column is the `figure`, a column with no heading (or
 * headed "Actions") is `actions`, a bar is a `bar`, and the rest are `meta`.
 *
 * - `eyebrow`: what kind of thing the row is, in small capitals above its name.
 * - `state`: a badge, opposite the eyebrow.
 * - `figure`: the one amount the row is read for, opposite its name.
 * - `meta`: a labelled value on the quiet line ("Due Tue 15 Dec").
 * - `plain`: the same without its label, for a value that explains itself.
 * - `note`: words that need no label, on a quiet line of their own.
 * - `bar`: a magnitude bar, across the slip.
 * - `actions`: links and buttons, across the foot at a thumb's size.
 * - `hide`: left off the slip (the table still shows it).
 */
export type SlipRole =
  'eyebrow' | 'state' | 'figure' | 'meta' | 'plain' | 'note' | 'bar' | 'actions' | 'hide';

export interface Column {
  key: string;
  header: string;
  numeric?: boolean;
  /** Marks the column that identifies the row; it becomes the card heading. */
  lead?: boolean;
  className?: string;
  /** Where the column sits on a phone's slip; see SlipRole. */
  slip?: SlipRole;
  /** On a phone, shown only once the row is tapped open; see RowFold. */
  fold?: boolean;
  /**
   * On a phone, this column's link is the whole row's: for a list whose rows
   * each have a page of their own. In the actions column the link's words are
   * then left to screen readers. Not with `fold`, where a tap opens the row.
   */
  opens?: boolean;
}

/** Each column's place on a slip: its own, or the one its shape implies. */
export function slipRoles(columns: readonly Column[]): Map<string, SlipRole | 'lead'> {
  const lead = columns.find((column) => column.lead) ?? columns[0];
  const figureNamed = columns.some((column) => column.slip === 'figure');
  const lastNumeric = [...columns]
    .reverse()
    .find((column) => column.numeric && column !== lead && column.slip === undefined);
  return new Map(
    columns.map((column) => [
      column.key,
      column === lead
        ? 'lead'
        : (column.slip ??
          (column.header === '' || column.header === 'Actions'
            ? column.className?.includes('bar-cell')
              ? 'bar'
              : 'actions'
            : !figureNamed && column === lastNumeric
              ? 'figure'
              : 'meta')),
    ]),
  );
}

/**
 * The column's name inside each cell, for a screen reader on a phone or
 * tablet. There the header row is hidden and the cells restacked, and a cell
 * read alone was a bare "$15.00" or "Not sent". CSS shows it to no one and
 * leaves it out where the full table, with its header row, is drawn.
 */
function HiddenHeader({ column }: { column: Column }) {
  // A column drawn with no heading still needs one for a screen reader moving
  // through the table (an empty header cell is announced as nothing).
  const name = column.className?.includes('bar-cell') ? 'Share of the total' : 'Actions';
  return <span className="visually-hidden">{name}</span>;
}

function CellName({ header }: { header: string }) {
  return header ? <span className="cell-name">{header}: </span> : null;
}

/** A cell that only says there is nothing to say, which a slip leaves out. */
function isBlank(cell: ReactNode): boolean {
  if (cell === null || cell === undefined || cell === false || cell === '' || cell === '—') {
    return true;
  }
  return isValidElement<{ children?: ReactNode }>(cell) && cell.props.children === '—';
}

function foldName(row: Row, lead: ReactNode): string {
  return row.foldLabel ?? (typeof lead === 'string' ? lead : 'this row');
}

/**
 * Opens a folded row on a phone. With every detail and control of every row
 * in view, a list of ten sales was ten small forms; folded, a row says what it
 * is and its figure, and the rest is a tap away. A checkbox, not a script,
 * like RowsMore: the stylesheet lays its label over the row and shows the
 * columns marked `fold` while it is ticked ("Folded slips" in globals.css).
 */
function RowFold({ name }: { name: string }) {
  return (
    <label className="row-fold">
      <input type="checkbox" className="visually-hidden" aria-label={`Details of ${name}`} />
    </label>
  );
}

export interface Row {
  key: string;
  cells: Record<string, ReactNode>;
  /** A fragment destination for a row in the table or stacked cards. */
  anchorId?: string;
  /** What a folded row is called, for "Details of Fern & Co, Drip bags". Left
      out where the lead cell is plain words, which are then its name. */
  foldLabel?: string;
  quiet?: boolean;
  /** For the phone ledger: the row's figure as a share of the largest, 0 to 1,
      drawn as a hairline under the line. */
  share?: number;
  /** For the phone ledger: the line's name, when the lead cell holds a link,
      which cannot sit inside the line's own tap target. */
  label?: ReactNode;
  /** For the phone ledger: where the row's own page is, offered when it opens. */
  href?: string;
  hrefLabel?: string;
}

/**
 * On a phone, a table with many rows is shown as a ledger instead of cards:
 * one line per row, naming it and giving one figure, which opens to show the
 * rest. A long list shows its first rows and offers the others, so the
 * sections below are not pushed out of reach as the range grows.
 */
export interface Ledger {
  /** The column whose figure each line shows. */
  figure: string;
  /** Lines shown before the rest are offered. */
  preview?: number;
  /** What the rows are, for "Show all 90 days". */
  noun: string;
  /** Reverse ascending date rows for the phone ledger. */
  newestFirst?: boolean;
}

const DEFAULT_PREVIEW = 10;

/**
 * Slips shown on a phone before the rest are offered. A slip is five or six
 * times the height of a table row, so a table of thirty runs to a dozen
 * screens; the first few fit one, and the rest are a tap away. The stylesheet
 * does the hiding ("Long tables on a phone"), so a desk still sees every row.
 */
export const SLIP_PREVIEW = 6;

/** Whether a list of this length is cut short on a phone; see SLIP_PREVIEW. */
export function isCapped(count: number): boolean {
  // Not worth hiding one or two: the button would take the space they would.
  return count > SLIP_PREVIEW + 2;
}

/**
 * The control under a list cut short on a phone. Put it after a table or list
 * with the class `capped`, inside the same `.table-wrap` or `.search-results`.
 * A checkbox, not a script: the page stays a server component, and the
 * stylesheet shows the rest of the rows while it is ticked.
 */
export function RowsMore({ count, noun = 'rows' }: { count: number; noun?: string | undefined }) {
  return (
    <label className="rows-more">
      <input type="checkbox" className="visually-hidden" />
      <span className="rows-more-closed">
        Show all {count} {noun}
      </span>
      <span className="rows-more-open">Show the first {SLIP_PREVIEW} only</span>
    </label>
  );
}

export function DataTable({
  caption,
  columns,
  rows,
  footer,
  empty = 'Nothing recorded yet.',
  title,
  headingId,
  action,
  ledger,
  cardsUntil,
  slips = true,
  noun = 'rows',
  more,
}: {
  caption: string;
  columns: Column[];
  rows: Row[];
  footer?: Record<string, ReactNode>;
  empty?: string;
  /** Rendered as the panel's heading. Given here rather than beside the table
      so the heading and the rows it names cannot drift apart. */
  title?: string | undefined;
  /** Focus target for an in-page section link. */
  headingId?: string | undefined;
  /** A link or control belonging to this table, shown opposite the heading. */
  action?: ReactNode | undefined;
  ledger?: Ledger | undefined;
  /** Cards up to tablet width rather than only on a phone, for a table too
      wide (or holding a form) to fit between 640px and 960px. */
  cardsUntil?: 'tablet' | undefined;
  /** False for a table whose phone layout is its own (see "Repeating bills"). */
  slips?: boolean | undefined;
  /** What the rows are, for "Show all 23 products" on a phone. */
  noun?: string | undefined;
  /** A link to where the whole list is kept, across the foot of the panel. */
  more?: ReactNode | undefined;
}) {
  const roles = slipRoles(columns);
  const folded = columns.filter((column) => column.fold);
  const foot = more ? <div className="table-more">{more}</div> : null;
  // A table with a ledger is already a short list on a phone.
  const capped = !ledger && isCapped(rows.length);
  const head = title ? (
    <div className="panel-head">
      <h2
        id={headingId}
        className={headingId ? 'shortcut-target' : undefined}
        tabIndex={headingId ? -1 : undefined}
      >
        {title}
      </h2>
      {action}
    </div>
  ) : null;

  if (rows.length === 0) {
    return (
      <div className="table-wrap">
        {head}
        <p className="empty">{empty}</p>
        {foot}
      </div>
    );
  }

  return (
    <div className={ledger ? 'table-wrap has-ledger' : 'table-wrap'}>
      {head}
      {ledger ? (
        <LedgerList
          caption={caption}
          columns={columns}
          rows={ledger.newestFirst ? [...rows].reverse() : rows}
          footer={footer}
          {...ledger}
        />
      ) : null}
      <div className="table-scroll">
        <table
          className={[
            'stack-on-mobile',
            cardsUntil === 'tablet' ? 'stack-on-tablet' : '',
            slips ? 'slips' : '',
            folded.length > 0 ? 'folds' : '',
            capped ? 'capped' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <caption className="visually-hidden">{caption}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={[column.numeric ? 'numeric' : '', column.className ?? '']
                    .filter(Boolean)
                    .join(' ')}
                >
                  {column.header || <HiddenHeader column={column} />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.key}
                id={row.anchorId}
                tabIndex={row.anchorId ? -1 : undefined}
                className={row.quiet ? 'row-quiet' : undefined}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    data-label={column.header}
                    data-slip={roles.get(column.key)}
                    data-fold={column.fold ? '' : undefined}
                    data-opens={column.opens ? '' : undefined}
                    className={[
                      column.numeric ? 'numeric' : '',
                      column.lead ? 'cell-lead' : '',
                      isBlank(row.cells[column.key]) ? 'cell-none' : '',
                      column.className ?? '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <CellName header={column.header} />
                    <div className="cell-value">{row.cells[column.key]}</div>
                    {roles.get(column.key) === 'lead' &&
                    folded.some((each) => !isBlank(row.cells[each.key])) ? (
                      <RowFold name={foldName(row, row.cells[column.key])} />
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {footer ? (
            <tfoot>
              <tr>
                {columns.map((column) => {
                  const value = footer[column.key];
                  // Restacked on a phone every cell prints its column name, so
                  // a footer that only totals three of six columns produced
                  // three headings with nothing under them. Empty footer cells
                  // are dropped from the stacked view, and the lead cell — the
                  // one holding "Total" — is its heading rather than a labelled
                  // value.
                  const className = [
                    column.numeric ? 'numeric' : '',
                    value === undefined || value === '' ? 'cell-blank' : '',
                    column.lead ? 'cell-lead' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  return (
                    <td
                      key={column.key}
                      data-label={column.header}
                      data-slip={roles.get(column.key)}
                      className={className || undefined}
                    >
                      {value === undefined || value === '' ? null : (
                        <CellName header={column.header} />
                      )}
                      <div className="cell-value">{value ?? ''}</div>
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {capped ? <RowsMore count={rows.length} noun={noun} /> : null}
      {foot}
    </div>
  );
}

function LedgerList({
  caption,
  columns,
  rows,
  footer,
  figure,
  preview = DEFAULT_PREVIEW,
  noun,
}: {
  caption: string;
  columns: Column[];
  rows: Row[];
  footer?: Record<string, ReactNode> | undefined;
} & Ledger) {
  const lead = columns.find((column) => column.lead) ?? columns[0]!;
  const details = columns.filter((column) => column !== lead && column.key !== figure);
  // Not worth hiding one or two: the button would take the space they would.
  const shown = rows.length > preview + 2 ? rows.slice(0, preview) : rows;
  const rest = rows.slice(shown.length);

  const line = (row: Row) => (
    <li key={row.key} className={row.quiet ? 'ledger-line ledger-quiet' : 'ledger-line'}>
      <details>
        <summary>
          <span className="ledger-label">{row.label ?? row.cells[lead.key]}</span>
          <span className="ledger-figure">{row.cells[figure]}</span>
          {row.share !== undefined ? (
            <span className="ledger-share" aria-hidden="true">
              <span style={{ width: `${Math.max(0, Math.min(1, row.share)) * 100}%` }} />
            </span>
          ) : null}
        </summary>
        <dl className="ledger-detail">
          {details.map((column) =>
            row.cells[column.key] === '' || row.cells[column.key] === undefined ? null : (
              <div key={column.key}>
                <dt>{column.header}</dt>
                <dd className={column.numeric ? 'numeric' : undefined}>{row.cells[column.key]}</dd>
              </div>
            ),
          )}
          {row.href ? (
            <div className="ledger-open">
              <a href={row.href}>{row.hrefLabel ?? 'Open'}</a>
            </div>
          ) : null}
        </dl>
      </details>
    </li>
  );

  return (
    <div className="ledger" role="group" aria-label={caption}>
      <ul>{shown.map(line)}</ul>
      {rest.length > 0 ? (
        <details className="ledger-more">
          <summary>
            <span className="ledger-more-closed">
              Show all {rows.length} {noun}
            </span>
            <span className="ledger-more-open">Show the first {shown.length} only</span>
          </summary>
          <ul>{rest.map(line)}</ul>
        </details>
      ) : null}
      {footer ? (
        <div className="ledger-total">
          <span className="ledger-label">{footer[lead.key]}</span>
          <span className="ledger-figure">{footer[figure]}</span>
        </div>
      ) : null}
    </div>
  );
}
