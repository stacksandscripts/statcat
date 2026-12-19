import { requireCapability } from '@/lib/auth/current';
import { AppShell } from '@/components/app-shell';
import { currentShop } from '@/lib/shops/current';
import { listRevenueLines } from '@/lib/revenue/lines';
import { MAX_IMPORT_ROWS, templateHeaders } from '@/lib/import/check';
import { ImportForm } from './import-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Import' };

/**
 * Importing many entries at once from a CSV file (Phase 5): a shop's daily
 * counter revenue, or its expenses. For administrators and the owner.
 */
export default async function ImportPage() {
  const user = await requireCapability('entries:import', '/import');
  const shop = await currentShop();
  const lines = await listRevenueLines(shop.id);

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Import</h1>
            <p>
              Add many days of counter revenue, or many expenses, from a CSV file. Every row is
              checked first, and nothing is saved unless the whole file is clean.
            </p>
          </div>
        </div>

        <section className="panel">
          <div className="panel-head">
            <h2>Start from a template</h2>
          </div>
          <div className="panel-body stack">
            <div className="form-actions">
              <a href="/api/import/template?kind=revenue" className="button secondary" download>
                Daily revenue template
              </a>
              <a href="/api/import/template?kind=expenses" className="button secondary" download>
                Expenses template
              </a>
            </div>
            <ul className="muted small import-rules">
              <li>
                Daily revenue columns: {templateHeaders('revenue', lines).join(', ')}.
                {lines.length > 0
                  ? ' This shop counts in lines, so each line has its own column.'
                  : null}{' '}
                One row per day; a day already recorded is refused.
              </li>
              <li>Expenses columns: {templateHeaders('expenses', lines).join(', ')}.</li>
              <li>
                Dates as YYYY-MM-DD, like 2026-03-31. Amounts as plain numbers, like 1234.50. Notes
                may be left empty.
              </li>
              <li>
                Categories, payees and staff must already be on the Lists page, spelled the same. A
                file never adds one. Salary is paid to staff; every other category to a payee tagged
                with it.
              </li>
              <li>Up to {MAX_IMPORT_ROWS} rows in one file.</li>
            </ul>
          </div>
        </section>

        <ImportForm />
      </main>
    </AppShell>
  );
}
