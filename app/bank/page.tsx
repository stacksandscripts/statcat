import Link from 'next/link';
import { requireCapability } from '@/lib/auth/current';
import {
  bankSetUp,
  bankTotal,
  bankTotalsByShop,
  checkFreshness,
  getBankLink,
  listBankAccounts,
  type BankAccount,
} from '@/lib/bank/balances';
import { formatCents } from '@/lib/money';
import { formatDayOf, formatTime } from '@/lib/reporting/days';
import { getBusinessSettings } from '@/lib/settings/business';
import { listShops, tradingShops } from '@/lib/shops/shops';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column, type Row } from '@/components/data-table';
import { Stat } from '@/components/stat';
import {
  AccountShopForm,
  CheckBalancesForm,
  ConnectBankForm,
  DisconnectBankForm,
  HideAccountForm,
} from './bank-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Bank' };

const COLUMNS: Column[] = [
  { key: 'account', header: 'Account', lead: true },
  { key: 'shop', header: 'Shop', slip: 'actions', className: 'bank-shop-cell', fold: true },
  { key: 'balance', header: 'Balance', numeric: true, slip: 'figure' },
  { key: 'available', header: 'Available', numeric: true, slip: 'meta', fold: true },
  { key: 'asOf', header: 'As of', slip: 'meta', fold: true },
  { key: 'hide', header: '', slip: 'actions', fold: true },
];

const SHOP_COLUMNS: Column[] = [
  { key: 'shop', header: 'Shop', lead: true },
  { key: 'accounts', header: 'Accounts', numeric: true, slip: 'meta' },
  { key: 'total', header: 'Balance', numeric: true, slip: 'figure' },
];

/** "19:41": the headline keeps to the time, with the day under it. */
function checkedTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

function money(cents: number | null, currency: string, locale: string) {
  if (cents === null) return <span className="muted">—</span>;
  const text = formatCents(cents, { currency, locale });
  if (cents === 0) return <span className="is-zero">{text}</span>;
  return cents < 0 ? <span className="is-negative">{text}</span> : text;
}

/**
 * What the business's bank accounts hold, read through SimpleFIN Bridge.
 *
 * The owner's alone (bank:read). Optional: nothing in the books reads from
 * here, and a check that fails leaves the last figures with what went wrong.
 * The figures are stored, so the page opens without waiting on a bank; old
 * ones are checked again from the browser once it has opened.
 */
export default async function BankPage() {
  const user = await requireCapability('bank:read', '/bank');
  const business = await getBusinessSettings();
  const setUp = bankSetUp();
  const link = await getBankLink();
  const accounts = link ? await listBankAccounts(link.id) : [];
  const shown = accounts.filter((each) => !each.hidden);
  const hidden = accounts.filter((each) => each.hidden);
  const total = bankTotal(accounts, business.currency);
  const freshness = link ? checkFreshness(link) : null;
  const shops = await listShops();
  // With one shop there is nothing to choose, unless an account is already
  // in a shop since retired.
  const byShop = tradingShops(shops).length > 1 || accounts.some((each) => each.shopId !== null);
  const columns = byShop ? COLUMNS : COLUMNS.filter((column) => column.key !== 'shop');
  const shopTotals = byShop ? bankTotalsByShop(accounts, business.currency) : [];
  const shopRows: Row[] = [
    ...shops
      .map((shop) => ({ shop, total: shopTotals.find((each) => each.shopId === shop.id) }))
      .filter((each) => each.total !== undefined)
      .map(({ shop, total }) => ({
        key: String(shop.id),
        cells: {
          shop: (
            <span className="bank-shop-name" data-tone={shop.tone}>
              {shop.name}
            </span>
          ),
          accounts: total!.accounts.toLocaleString(),
          total: money(total!.cents, business.currency, business.locale),
        },
      })),
    ...shopTotals
      .filter((each) => each.shopId === null)
      .map((total) => ({
        key: 'shared',
        cells: {
          shop: (
            <span className="bank-shop-name" data-shared="">
              Shared by all shops
            </span>
          ),
          accounts: total.accounts.toLocaleString(),
          total: money(total.cents, business.currency, business.locale),
        },
      })),
  ];

  const rows = (list: readonly BankAccount[]): Row[] =>
    list.map((each) => ({
      key: String(each.id),
      foldLabel: each.name,
      cells: {
        // The bank sits on a quiet line under the account, not in a column
        // of its own, so neither wraps to two words a line.
        account: (
          <>
            <span className="cell-main">{each.name}</span>
            {each.institution ? <span className="cell-sub">{each.institution}</span> : null}
            {each.readError ? <span className="bank-read-error">{each.readError}</span> : null}
          </>
        ),
        shop: <AccountShopForm account={each} shops={shops} />,
        balance: money(each.balanceCents, each.currency, business.locale),
        available: money(each.availableCents, each.currency, business.locale),
        asOf: each.balanceAt ? (
          <span className="nowrap">{formatTime(each.balanceAt, business.timezone)}</span>
        ) : (
          <span className="muted">—</span>
        ),
        hide: <HideAccountForm account={each} />,
      },
    }));

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Analysis</p>
            <h1>Bank</h1>
            <p>
              What each bank account holds, read through SimpleFIN Bridge · only you can see this
            </p>
          </div>
          {link ? (
            <div className="head-actions">
              <CheckBalancesForm stale={setUp && freshness!.stale} recent={freshness!.recent} />
            </div>
          ) : null}
        </div>

        {!setUp ? (
          <p className="notice" role="status">
            Bank balances are not set up on this machine yet. Whoever installed Statcat adds
            BANK_LINK_KEY to its settings file (see “Bank balances” in the runbook), and then you
            can connect here.
          </p>
        ) : null}

        {link?.checkError ? (
          <p className="notice" role="status">
            SimpleFIN said: {link.checkError}
          </p>
        ) : null}

        {link ? (
          <>
            <section className="stats" aria-label="Bank totals">
              <Stat
                label="Total in shown accounts"
                cents={total.cents}
                lead
                note={
                  total.otherCurrency > 0
                    ? `${total.otherCurrency} in another currency not added in`
                    : undefined
                }
              />
              <Stat label="Accounts shown" value={`${shown.length} of ${accounts.length}`} />
              <Stat
                label="Last checked"
                value={link.checkedAt ? checkedTime(link.checkedAt, business.timezone) : 'Not yet'}
                note={link.checkedAt ? formatDayOf(link.checkedAt, business.timezone) : undefined}
              />
            </section>

            <div className="bank-sections">
              {shopRows.length > 0 ? (
                <DataTable
                  title="By shop"
                  noun="shops"
                  caption="The shown accounts in each shop, and those every shop shares, added up in the business’s currency"
                  columns={SHOP_COLUMNS}
                  rows={shopRows}
                />
              ) : null}

              <DataTable
                title="Accounts"
                noun="accounts"
                caption={
                  byShop
                    ? 'Each account SimpleFIN reports with its bank, the shop whose money it holds, its balance, what is available to spend and when the bank last updated it'
                    : 'Each account SimpleFIN reports with its bank, its balance, what is available to spend and when the bank last updated it'
                }
                columns={columns}
                rows={rows(shown)}
                empty={
                  accounts.length === 0
                    ? 'SimpleFIN has not reported any accounts yet. Add your banks on SimpleFIN Bridge, then check again.'
                    : 'Every account is hidden. Show one under Connection to bring it back.'
                }
              />

              <section className="panel" aria-labelledby="bank-connection">
                <header className="panel-head">
                  <div>
                    <h2 id="bank-connection">Connection</h2>
                  </div>
                </header>
                <div className="panel-body stack">
                  <p className="muted small">
                    Connected {formatTime(link.connectedAt, business.timezone)}. Banks usually
                    update SimpleFIN about once a day, so a balance can be a day old; Statcat checks
                    at most once an hour. It only reads balances and never moves money. Add or
                    remove banks on SimpleFIN Bridge.
                  </p>
                  {hidden.length > 0 ? (
                    // Hidden accounts are off the page: neither listed nor
                    // added in. They wait here, folded away, to be shown again.
                    <details className="bank-off-page">
                      <summary>
                        {hidden.length === 1
                          ? '1 account not shown'
                          : `${hidden.length.toLocaleString()} accounts not shown`}
                      </summary>
                      <ul aria-label="Accounts not shown on this page">
                        {hidden.map((each) => (
                          <li key={each.id}>
                            <span>
                              <span className="cell-main">{each.name}</span>
                              {each.institution ? (
                                <span className="cell-sub">{each.institution}</span>
                              ) : null}
                            </span>
                            <HideAccountForm account={each} />
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  <DisconnectBankForm linkId={link.id} />
                </div>
              </section>
            </div>
          </>
        ) : setUp ? (
          <section className="panel" aria-labelledby="bank-connect">
            <header className="panel-head">
              <div>
                <h2 id="bank-connect">Connect your bank</h2>
              </div>
            </header>
            <div className="panel-body bank-connect">
              <ol className="bank-steps">
                <li>
                  Open an account at{' '}
                  <a href="https://bridge.simplefin.org" target="_blank" rel="noreferrer">
                    SimpleFIN Bridge
                  </a>{' '}
                  (a small yearly fee, paid to them) and add each bank the business uses.
                </li>
                <li>Make a new setup token there for Statcat, and copy it.</li>
                <li>
                  Paste it into Setup token. Every account at every bank you added appears here.
                </li>
              </ol>
              <div className="stack">
                <ConnectBankForm />
              </div>
              <p className="muted small bank-connect-note">
                Optional. Needs this machine to be online; the books never depend on it. Not every
                bank works with SimpleFIN, so check yours there first. See{' '}
                <Link href="/settings">Settings</Link> for the rest of the business’s setup.
              </p>
            </div>
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
