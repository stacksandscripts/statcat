import { requireCapability } from '@/lib/auth/current';
import { AppShell } from '@/components/app-shell';
import { listManagedShops } from '@/lib/shops/manage';
import { formatDay, formatDayOf } from '@/lib/reporting/days';
import { getBusinessSettings } from '@/lib/settings/business';
import { listTaxRates } from '@/lib/settings/tax-rates';
import { SHOP_TONE_NAMES } from '@/lib/shops/tone';
import { AddLineForm, AddShopForm, LineItem, RetireShopForm, ShopDetailsForm } from './shop-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Shops' };

/**
 * The business's shops, and how each counts its till. The owner's alone.
 *
 * Nothing here deletes: a shop is retired, which keeps its books and stops
 * new entries, and a counter line is retired, which keeps it on the days that
 * used it.
 */
export default async function ShopsPage() {
  const user = await requireCapability('shops:manage', '/shops');
  const [shops, business, taxRates] = await Promise.all([
    listManagedShops(),
    getBusinessSettings(),
    listTaxRates(),
  ]);
  const trading = shops.filter((shop) => !shop.retired).length;

  return (
    <AppShell user={user}>
      <main className="page shops-page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Shops</h1>
            <p className="muted">
              Where the business trades. Each shop keeps its own books and wears its own colour, so
              everyone can see at a glance which shop they are recording in.
            </p>
          </div>
          <p className="shops-count" aria-live="polite">
            <span className="shops-count-figure">{trading}</span>
            <span className="muted small">{trading === 1 ? 'shop trading' : 'shops trading'}</span>
          </p>
        </div>

        <section className="panel" aria-labelledby="shops-add">
          <header className="panel-head">
            <div>
              <h2 id="shops-add">Add a shop</h2>
              <p className="muted small">
                It trades from today, in the first colour no other trading shop wears.
              </p>
            </div>
          </header>
          <div className="panel-body">
            <AddShopForm />
          </div>
        </section>

        <ol className="shop-cards">
          {shops.map((shop, index) => {
            const activeLines = shop.lines.filter((line) => line.active);
            return (
              <li
                key={shop.id}
                className="panel shop-card"
                data-tone={shop.tone}
                data-retired={shop.retired ? 'true' : undefined}
                style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
              >
                <section aria-labelledby={`shop-${shop.id}`}>
                  <header className="panel-head shop-card-head">
                    <div className="shop-card-title">
                      <span className="shop-card-mark" aria-hidden="true">
                        {shop.name.slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <h2 id={`shop-${shop.id}`}>{shop.name}</h2>
                        <p className="muted small">
                          {SHOP_TONE_NAMES[shop.tone - 1]} ·{' '}
                          {shop.daysRecorded === 0
                            ? 'no days recorded yet'
                            : `${shop.daysRecorded} ${shop.daysRecorded === 1 ? 'day' : 'days'} recorded, last ${formatDay(shop.lastRecorded!)}`}
                        </p>
                      </div>
                    </div>
                    {shop.retired ? (
                      <span className="badge is-warn">
                        Retired
                        {shop.retiredAt ? ` ${formatDayOf(shop.retiredAt, business.timezone)}` : ''}
                      </span>
                    ) : (
                      <span className="badge is-good">Trading</span>
                    )}
                  </header>
                  <div className="panel-body shop-card-body">
                    <ShopDetailsForm shop={shop} />

                    <div className="shop-lines">
                      <h3>Counter lines</h3>
                      <p className="muted small">
                        {activeLines.length === 0
                          ? 'This shop counts its till as one figure. Add lines to count it in parts, such as a counter and a window, that add up to the day’s figure.'
                          : 'Each day asks for these, in this order, and the day’s counter figure is their sum.'}
                      </p>
                      {shop.lines.length > 0 ? (
                        <ul className="shop-line-list">
                          {shop.lines.map((line) => {
                            const at = activeLines.indexOf(line);
                            return (
                              <LineItem
                                key={line.id}
                                line={line}
                                atStart={at === 0}
                                atEnd={at === activeLines.length - 1}
                                shopRetired={shop.retired}
                                taxRates={taxRates}
                              />
                            );
                          })}
                        </ul>
                      ) : null}
                      {shop.retired ? null : <AddLineForm shopId={shop.id} shopName={shop.name} />}
                    </div>

                    {shop.retired || trading > 1 ? (
                      <RetireShopForm shop={shop} />
                    ) : (
                      <p className="muted small shop-retire-form">
                        The last shop trading cannot be retired. Add another shop first.
                      </p>
                    )}
                  </div>
                </section>
              </li>
            );
          })}
        </ol>
      </main>
    </AppShell>
  );
}
