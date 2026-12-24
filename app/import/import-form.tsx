'use client';

import { ControlledSelect } from '@/components/controlled';
import Link from 'next/link';
import { useActionState, useState } from 'react';
import { DataTable } from '@/components/data-table';
import { Money, MoneyText } from '@/components/money';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { IMPORT_LABEL, type ImportKind } from '@/lib/import/check';
import { importAction, type ImportState } from './actions';

const EMPTY: ImportState = {};

export function ImportForm() {
  const [state, action, pending] = useActionState(importAction, EMPTY);
  const [kind, setKind] = useState<ImportKind>(state.kind ?? 'revenue');
  const shopLabel = useShopLabel();
  const ready = state.ready;
  // What was checked, not what the list has been moved to since: the panel
  // below describes the file that will be imported.
  const checked = state.kind ?? kind;
  const noun = (count: number) =>
    checked === 'revenue' ? (count === 1 ? 'day' : 'days') : count === 1 ? 'expense' : 'expenses';

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2>Check a file</h2>
        </div>
        <div className="panel-body">
          <form action={action} className="stack entry-form" aria-busy={pending}>
            <ShopField />
            <input type="hidden" name="intent" value="check" />
            {/* The file is let go after each check, to be chosen again once it is
                corrected; what it holds stays as chosen. */}
            <div className="fields">
              <div className="field">
                <label htmlFor="import-kind">The file holds</label>
                <ControlledSelect
                  id="import-kind"
                  name="kind"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as ImportKind)}
                  disabled={pending}
                >
                  <option value="revenue">{IMPORT_LABEL.revenue}</option>
                  <option value="expenses">{IMPORT_LABEL.expenses}</option>
                </ControlledSelect>
              </div>
              <div className="field wide">
                <label htmlFor="import-file">CSV file</label>
                <input
                  id="import-file"
                  name="file"
                  type="file"
                  accept=".csv,text/csv"
                  required
                  disabled={pending}
                />
              </div>
            </div>
            {state.error && !ready ? (
              <p className="error" role="alert">
                {state.error}
              </p>
            ) : null}
            <div className="form-actions">
              <button type="submit" disabled={pending}>
                {pending ? 'Checking…' : 'Check file'}
              </button>
            </div>
          </form>
        </div>
      </section>

      {state.problems && state.problems.length > 0 ? (
        <section>
          <DataTable
            title={`${state.problems.length} ${state.problems.length === 1 ? 'problem' : 'problems'} in ${state.fileName ?? 'the file'}`}
            caption="Problems found in the file"
            columns={[
              { key: 'row', header: 'Row', lead: true },
              { key: 'problem', header: 'Problem' },
            ]}
            rows={state.problems.map((problem, index) => ({
              key: String(index),
              cells: {
                row: problem.line === null ? 'File' : `Row ${problem.line}`,
                problem: problem.message,
              },
            }))}
          />
          <p className="muted small">
            Nothing was saved. Fix these in the file, then check it again. Row numbers count the
            heading row as row 1, as a spreadsheet does.
          </p>
        </section>
      ) : null}

      {ready ? (
        <section className="panel">
          <div className="panel-head">
            <h2>Ready to import</h2>
          </div>
          <div className="panel-body stack">
            <p>
              {state.fileName} has {ready.count} {noun(ready.count)}, from {ready.from} to{' '}
              {ready.to}, totalling <MoneyText cents={ready.totalCents} />. No problems found.
            </p>
            <DataTable
              caption="The entries in the file"
              columns={[
                { key: 'date', header: 'Date', lead: true },
                ...(checked === 'expenses'
                  ? [{ key: 'detail', header: 'Category · paid to' }]
                  : []),
                { key: 'amount', header: 'Amount', numeric: true },
                { key: 'notes', header: 'Notes' },
              ]}
              rows={ready.rows.map((row) => ({
                key: String(row.line),
                cells: {
                  date: row.date,
                  detail: row.detail,
                  amount: <Money cents={row.amountCents} />,
                  notes: row.notes ?? '',
                },
              }))}
            />
            {ready.count > ready.rows.length ? (
              <p className="muted small">
                The first {ready.rows.length} are shown; all {ready.count} will be imported.
              </p>
            ) : null}
            <form action={action} className="stack">
              <ShopField />
              <input type="hidden" name="intent" value="save" />
              <input type="hidden" name="kind" value={state.kind} />
              <input type="hidden" name="fileName" value={state.fileName} />
              <input type="hidden" name="importKey" value={ready.importKey} />
              <input type="hidden" name="csv" value={ready.csv} />
              {state.error ? (
                <p className="error" role="alert">
                  {state.error}
                </p>
              ) : null}
              <div className="form-actions">
                <button type="submit" disabled={pending}>
                  {pending ? 'Importing…' : shopLabel(`Import ${ready.count} ${noun(ready.count)}`)}
                </button>
              </div>
            </form>
          </div>
        </section>
      ) : null}

      {state.saved ? (
        <p className="success" role="status">
          {shopLabel(`Imported ${state.saved} ${noun(state.saved)}`)}. Each one can be corrected or
          voided on the <Link href="/corrections">Corrections</Link> page.
        </p>
      ) : null}
    </>
  );
}
