import Link from 'next/link';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import {
  listReferenceRows,
  referenceTable,
  type ReferenceKind,
} from '@/lib/revenue/reference-data';
import { AppShell } from '@/components/app-shell';
import { currentShop } from '@/lib/shops/current';
import { DataTable, type Column } from '@/components/data-table';
import { DirectorySearch } from '@/components/directory-search';
import { FinancialAction } from '@/components/financial-action';
import { listPayees } from '@/lib/revenue/payees';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { normalizeKey } from '@/lib/normalize';
import { getBuyerDetails } from '@/lib/revenue/buyers';
import { getCategoryPay } from '@/lib/revenue/pay-categories';
import { getCategoryStock } from '@/lib/revenue/stock-categories';
import {
  BuyerDetailsForm,
  CategoryPayForm,
  CategoryStockForm,
  CreateForm,
  MergeForm,
  PayeeCategoriesForm,
  PayeeCreateForm,
  RenameForm,
  ReorderForm,
  RetireForm,
} from './reference-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Lists' };

const KINDS: { kind: ReferenceKind; label: string; plural: string }[] = [
  { kind: 'buyer', label: 'buyer', plural: 'Buyers' },
  { kind: 'brand', label: 'brand', plural: 'Brands' },
  { kind: 'variety', label: 'product name', plural: 'Product names' },
  { kind: 'category', label: 'expense category', plural: 'Expense categories' },
  { kind: 'staff', label: 'staff member', plural: 'Staff' },
  { kind: 'payee', label: 'payee', plural: 'Payees' },
];

function stateLabel(isActive: boolean) {
  return isActive ? <span className="muted">In use</span> : <span className="badge">Retired</span>;
}

export default async function ReferencePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireCapability('reference:edit', '/reference');
  const params = await searchParams;
  const meta = KINDS.find(({ kind }) => kind === params.kind) ?? KINDS[0]!;
  const { kind } = meta;
  const shop = await currentShop();
  const table = referenceTable(kind);
  const mayMerge = can(user, 'reference:merge');
  // Do not pass salary usage counts to a viewer who may only see staff names.
  const showUsage = kind !== 'staff' || can(user, 'pay:read');
  const isPayee = kind === 'payee';
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : '';
  const needle = normalizeKey(query);

  const [rows, payees, categories] = await Promise.all([
    listReferenceRows(kind, shop.id),
    isPayee ? listPayees({ active: false }) : [],
    isPayee ? listExpenseCategories() : [],
  ]);
  const visible = needle ? rows.filter(({ name }) => normalizeKey(name).includes(needle)) : rows;
  const selectedIndex = rows.findIndex(({ id }) => String(id) === params.item);
  const selected = rows[selectedIndex];
  const selectedForm = selected && {
    id: selected.id,
    isActive: selected.isActive,
    name: selected.name,
    version: selected.version,
  };

  const billing = kind === 'buyer' && selected ? await getBuyerDetails(shop.id, selected.id) : null;

  // Which categories pay staff is the owner's to say, and to see said.
  const categoryPay =
    kind === 'category' && selected && can(user, 'pay:read')
      ? await getCategoryPay(selected.id)
      : null;
  // Which categories buy stock is the owner's too, for profit and loss.
  const categoryStock =
    kind === 'category' && selected && can(user, 'cost:read')
      ? await getCategoryStock(selected.id)
      : null;

  const tagsOf = new Map(payees.map((payee) => [payee.id, payee.categoryIds]));
  const tagOptions = categories
    .filter((category) => !category.paysStaff)
    .map(({ id, name }) => ({ id, name }));
  const listHref = `/reference?kind=${kind}`;
  const resultsHref = query ? `${listHref}&q=${encodeURIComponent(query)}` : listHref;
  const columns: Column[] = [
    { key: 'name', header: 'Name', lead: true, opens: true },
    ...(isPayee ? [{ key: 'paidUnder', header: 'Paid under' }] : []),
    ...(showUsage
      ? [{ key: 'used', header: 'Used by', numeric: true, slip: 'meta' as const }]
      : []),
    { key: 'state', header: 'State', slip: 'plain' },
  ];

  return (
    <AppShell user={user}>
      <main className="page admin-directory">
        <header className="page-head directory-heading">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Lists</h1>
            <p>
              {table.perShop
                ? `Buyer names at ${shop.name}.`
                : table.seenBy
                  ? `${meta.plural} who work at ${shop.name}.`
                  : `${meta.plural} shared across shops.`}
            </p>
          </div>
          {!selected ? (
            <FinancialAction
              key={kind}
              trigger={`Add ${meta.label}`}
              title={`Add ${meta.label}`}
              description={
                table.perShop
                  ? `This buyer will be available at ${shop.name}.`
                  : table.seenBy
                    ? `This person will work at ${shop.name}. The owner adds other shops on the Pay page.`
                    : 'This name will be available at every shop.'
              }
              eyebrow={false}
            >
              {isPayee ? (
                <PayeeCreateForm categories={tagOptions} />
              ) : (
                <CreateForm kind={kind} label={meta.label} />
              )}
            </FinancialAction>
          ) : null}
        </header>

        <nav className="segmented reference-tabs" aria-label="Which list">
          {KINDS.map((each) => (
            <Link
              key={each.kind}
              href={`/reference?kind=${each.kind}`}
              aria-current={each.kind === kind ? 'page' : undefined}
            >
              {each.plural}
            </Link>
          ))}
        </nav>

        {selected && selectedForm ? (
          <section className="panel directory-detail" aria-labelledby="reference-record">
            <header className="panel-head">
              <div>
                <h2 id="reference-record">{selected.name}</h2>
                <p className="directory-record-state small">
                  {stateLabel(selected.isActive)}
                  {showUsage ? (
                    <span className="muted">
                      Used by {selected.usageCount.toLocaleString()}{' '}
                      {selected.usageCount === 1 ? 'entry' : 'entries'}
                    </span>
                  ) : null}
                </p>
              </div>
              <Link href={resultsHref} className="button secondary">
                Back to list
              </Link>
            </header>
            <div className="panel-body directory-detail-body" key={selected.id}>
              <section className="directory-setting" aria-label="Name">
                <h3>Name</h3>
                <RenameForm kind={kind} row={selectedForm} />
              </section>
              {billing ? (
                <section className="directory-setting" aria-label="Billing details">
                  <h3>Billing details</h3>
                  <p className="muted small">
                    Printed under “Bill to” on invoices to {selected.name}.
                  </p>
                  <BuyerDetailsForm buyer={billing} />
                </section>
              ) : null}
              {isPayee ? (
                <section className="directory-setting" aria-label="Payee categories">
                  <h3>Categories</h3>
                  <PayeeCategoriesForm
                    row={selectedForm}
                    categories={tagOptions}
                    chosen={tagsOf.get(selected.id) ?? []}
                  />
                </section>
              ) : null}
              {categoryPay ? (
                <section className="directory-setting" aria-label="Staff pay">
                  <h3>Staff pay</h3>
                  <p className="muted small">
                    {categoryPay.paysStaff
                      ? 'Pays staff: an expense here names the person paid, from the Staff list, and only you see who was paid what.'
                      : 'Does not pay staff: an expense here names a payee, which everyone who sees expenses can see.'}
                  </p>
                  <CategoryPayForm
                    row={selectedForm}
                    paysStaff={categoryPay.paysStaff}
                    fixed={categoryPay.fixed}
                  />
                </section>
              ) : null}
              {categoryStock ? (
                <section className="directory-setting" aria-label="Profit and loss">
                  <h3>Profit and loss</h3>
                  <p className="muted small">
                    {categoryStock.buysStock
                      ? 'Stock bought: these expenses count in the cost of goods sold, against the stock they bought.'
                      : categoryStock.outsideProfit
                        ? 'Not a business cost: these expenses are money out, such as what you draw or tax you pay over, and profit and loss lists them under net profit without taking them off it.'
                        : 'A running cost: these expenses are taken off gross profit, like rent.'}
                  </p>
                  <CategoryStockForm
                    row={selectedForm}
                    buysStock={categoryStock.buysStock}
                    outsideProfit={categoryStock.outsideProfit}
                    blocked={categoryStock.blocked}
                  />
                </section>
              ) : null}
              <section className="directory-setting" aria-label="Availability">
                <h3>Availability</h3>
                <p className="muted small">
                  {selected.isActive
                    ? 'In use: offered when a new entry is recorded.'
                    : 'Retired: no longer offered when a new entry is recorded.'}
                </p>
                <RetireForm kind={kind} row={selectedForm} />
              </section>
              {selected.sortOrder !== null ? (
                <section className="directory-setting" aria-label="List order">
                  <h3>List order</h3>
                  <ReorderForm
                    kind={kind}
                    row={selectedForm}
                    atStart={selectedIndex === 0}
                    atEnd={selectedIndex === rows.length - 1}
                  />
                </section>
              ) : null}
              {mayMerge ? (
                <details className="directory-setting directory-merge">
                  <summary>Merge with another {meta.label}</summary>
                  <p className="muted small">
                    Moves entries linked to {selected.name} to the name you keep, then retires this
                    one.
                    {table.references.length > 1
                      ? ` Affects ${table.references.length} tables.`
                      : ''}
                  </p>
                  <MergeForm
                    kind={kind}
                    row={selectedForm}
                    others={rows
                      .filter((other) => other.id !== selected.id)
                      .map(({ id, name, usageCount }) => ({
                        id,
                        name,
                        ...(showUsage ? { usageCount } : {}),
                      }))}
                  />
                </details>
              ) : null}
            </div>
          </section>
        ) : (
          <>
            <DirectorySearch
              action="/reference"
              label="Search list"
              placeholder={`Search ${meta.plural.toLowerCase()} by name`}
              query={query}
              clearHref={listHref}
            >
              <input type="hidden" name="kind" value={kind} />
            </DirectorySearch>
            <DataTable
              title={meta.plural}
              noun="names"
              caption={
                table.perShop
                  ? `Every ${meta.label} at ${shop.name}, in use first`
                  : table.seenBy
                    ? `Every ${meta.label} who works at ${shop.name}, in use first`
                    : `Every ${meta.label}, shared by every shop, in use first`
              }
              action={
                <span className="muted small">
                  {query ? `${visible.length.toLocaleString()} of ` : ''}
                  {rows.length.toLocaleString()} {rows.length === 1 ? 'record' : 'records'}
                </span>
              }
              columns={columns}
              empty={query ? 'No names match this search.' : `No ${meta.plural.toLowerCase()} yet.`}
              rows={visible.map((row) => ({
                key: String(row.id),
                cells: {
                  name: (
                    <Link
                      className="directory-record-link"
                      prefetch={false}
                      href={`${resultsHref}&item=${row.id}`}
                    >
                      {row.name}
                    </Link>
                  ),
                  ...(isPayee
                    ? {
                        paidUnder: categories
                          .filter((category) => tagsOf.get(row.id)?.includes(category.id))
                          .map((category) => category.name)
                          .join(', ') || <span className="muted">—</span>,
                      }
                    : {}),
                  ...(showUsage ? { used: row.usageCount } : {}),
                  state: stateLabel(row.isActive),
                },
              }))}
            />
          </>
        )}
      </main>
    </AppShell>
  );
}
