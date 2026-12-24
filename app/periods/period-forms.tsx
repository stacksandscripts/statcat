'use client';

import { useActionState } from 'react';
import { useKeptForm } from '@/components/use-kept-form';
import { FormMessage } from '@/components/form-message';
import { DataTable } from '@/components/data-table';
import { closeAccountingPeriod, reopenAccountingPeriod, type FormState } from '../days/actions';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

interface Period {
  id: number;
  periodStart: string;
  periodEnd: string;
  closedAt: Date;
  closedByName: string | null;
  note: string | null;
}

export function PeriodForms({ periods }: { periods: Period[] }) {
  const {
    state: closeState,
    pending: closing,
    form: closeForm,
  } = useKeptForm(closeAccountingPeriod, EMPTY);
  const [reopenState, reopenAction, reopening] = useActionState(reopenAccountingPeriod, EMPTY);
  const shopLabel = useShopLabel();

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2>Close a period</h2>
        </div>
        <div className="panel-body">
          <form {...closeForm} className="stack entry-form">
            <ShopField />
            <div className="fields">
              <div className="field">
                <label htmlFor="period-start">From</label>
                <input
                  id="period-start"
                  name="periodStart"
                  type="date"
                  required
                  disabled={closing}
                />
                <FieldError message={closeState.fieldErrors?.periodStart} />
              </div>
              <div className="field">
                <label htmlFor="period-end">To</label>
                <input id="period-end" name="periodEnd" type="date" required disabled={closing} />
                <FieldError message={closeState.fieldErrors?.periodEnd} />
              </div>
              <div className="field wide">
                <label htmlFor="period-note">Note</label>
                <input id="period-note" name="note" maxLength={NOTES_MAX} disabled={closing} />
              </div>
            </div>
            <FormMessage
              error={closeState.error}
              fieldErrors={closeState.fieldErrors}
              ok={closeState.ok}
            />
            <div className="form-actions">
              <button type="submit" disabled={closing}>
                {closing ? 'Closing…' : shopLabel('Close period')}
              </button>
            </div>
          </form>
        </div>
      </section>

      <section>
        <DataTable
          title="Closed periods"
          caption="Periods currently closed"
          empty="No periods are currently closed."
          columns={[
            { key: 'from', header: 'From', lead: true },
            { key: 'to', header: 'To' },
            { key: 'by', header: 'Closed by', fold: true },
            { key: 'note', header: 'Note', fold: true },
            { key: 'actions', header: 'Actions', fold: true },
          ]}
          rows={periods.map((period) => ({
            key: String(period.id),
            cells: {
              from: period.periodStart,
              to: period.periodEnd,
              by: period.closedByName ?? 'unknown',
              note: period.note ?? '',
              actions: (
                <form action={reopenAction}>
                  <ShopField />
                  <input type="hidden" name="id" value={period.id} />
                  <button type="submit" className="secondary" disabled={reopening}>
                    Reopen
                  </button>
                </form>
              ),
            },
          }))}
        />
        <FormMessage error={reopenState.error} fieldErrors={reopenState.fieldErrors} />
      </section>
    </>
  );
}
