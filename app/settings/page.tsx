import Link from 'next/link';
import { requireCapability } from '@/lib/auth/current';
import { getBankLink } from '@/lib/bank/balances';
import { AppShell } from '@/components/app-shell';
import { BrandMark } from '@/components/brand-mark';
import { getBusinessSettings, readCurrentLogo, readSettingsLocks } from '@/lib/settings/business';
import { formatCents } from '@/lib/money';
import { getUpdateNotice } from '@/lib/release/notice';
import { getUpdateRequest } from '@/lib/release/request';
import { updateView } from '@/lib/release/update-view';
import {
  FeaturesForm,
  InvoiceDetailsForm,
  InvoiceNumberingForm,
  LogoForm,
  SettingsForm,
  TaxRatesForm,
} from './settings-forms';
import { listTaxRates } from '@/lib/settings/tax-rates';
import { nextInvoiceNumber } from '@/lib/revenue/invoices';
import { UpdateCard, VersionPanel } from './version-panel';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Settings' };

/** Every IANA zone this runtime knows, with the stored one kept on offer. */
function timezones(current: string): string[] {
  const zones = Intl.supportedValuesOf('timeZone');
  return zones.includes(current) ? zones : [current, ...zones];
}

/**
 * The business's own details: what it is called, the money it counts in,
 * its clock, its ounce, and how it looks. The owner's alone.
 */
export default async function SettingsPage() {
  const user = await requireCapability('settings:edit', '/settings');
  const [business, locks, notice, updating, nextNumber, taxRates, logo, bankLink] =
    await Promise.all([
      getBusinessSettings(),
      readSettingsLocks(),
      getUpdateNotice(),
      getUpdateRequest(),
      nextInvoiceNumber(),
      listTaxRates(),
      readCurrentLogo(),
      getBankLink(),
    ]);
  const saved = business.version > 0;

  return (
    <AppShell user={user}>
      <main className="page settings-page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Settings</h1>
            <p className="muted">
              What the business is called, the money it counts in, its clock and its ounce. Every
              page, export and report reads them from here.
            </p>
          </div>
        </div>

        <UpdateCard view={updateView(notice, updating)} timeZone={business.timezone} />

        {!saved ? (
          <p className="notice" role="status">
            Nothing is saved yet, so the app is using the install’s defaults. Save once to make them
            the business’s own.
          </p>
        ) : null}

        <section className="panel" aria-labelledby="settings-business">
          <header className="panel-head">
            <div>
              <h2 id="settings-business">Business</h2>
              <p className="muted small">
                {formatCents(123456, business)} is how an amount reads now.
              </p>
            </div>
          </header>
          <div className="panel-body">
            <SettingsForm
              settings={business}
              locks={locks}
              timezones={timezones(business.timezone)}
            />
          </div>
        </section>

        <section className="panel" aria-labelledby="settings-features">
          <header className="panel-head">
            <div>
              <h2 id="settings-features">Features</h2>
              <p className="muted small">
                The parts of the app this business uses. Counter revenue, expenses, reports, search
                and corrections are always on.
              </p>
            </div>
          </header>
          <div className="panel-body">
            <FeaturesForm settings={business} locks={locks} />
          </div>
        </section>

        {business.features.stock ? (
          <section className="panel" aria-labelledby="settings-invoices">
            <header className="panel-head">
              <div>
                <h2 id="settings-invoices">Invoice numbers</h2>
                <p className="muted small">
                  Every invoice takes the next number in one series for the whole business.
                </p>
              </div>
            </header>
            <div className="panel-body">
              <InvoiceNumberingForm settings={business} nextNumber={nextNumber} />
            </div>
          </section>
        ) : null}

        {business.features.stock ? (
          <section className="panel" aria-labelledby="settings-invoice-details">
            <header className="panel-head">
              <div>
                <h2 id="settings-invoice-details">Invoice details</h2>
                <p className="muted small">
                  Who the business is on an invoice sent to another company: printed at the top of
                  every invoice.
                </p>
              </div>
            </header>
            <div className="panel-body">
              <InvoiceDetailsForm settings={business} />
            </div>
          </section>
        ) : null}

        {/* Shown with Products & stock off too: counter takings (0046) and
            sales without stock (0051) carry these rates as well. */}
        <section className="panel" aria-labelledby="settings-sales-tax">
          <header className="panel-head">
            <div>
              <h2 id="settings-sales-tax">Sales tax</h2>
              <p className="muted small">
                The rates the business charges: on invoices, product types, sales without stock and
                counter takings. Tax is collected for the tax office, so reports show it apart from
                revenue.
              </p>
            </div>
          </header>
          <div className="panel-body">
            <TaxRatesForm settings={business} rates={taxRates} />
          </div>
        </section>

        <section className="panel" aria-labelledby="settings-logo">
          <header className="panel-head">
            <div>
              <h2 id="settings-logo">Logo</h2>
              <p className="muted small">
                Shown beside the name in the menu, on the sign-in page, and at the top of every PDF:
                reports, invoices, statements and pay summaries.
              </p>
              {logo?.contentType === 'image/webp' ? (
                <p className="muted small" data-testid="logo-webp-note">
                  This logo was saved as WebP, which PDFs cannot print. Upload it again and it is
                  saved as a PNG.
                </p>
              ) : null}
            </div>
            <div className="settings-logo-preview" aria-label="Current logo" role="img">
              <BrandMark business={business} size="auth" />
            </div>
          </header>
          <div className="panel-body">
            <LogoForm version={business.version} hasLogo={business.logoId !== null} />
          </div>
        </section>

        <section className="panel" aria-labelledby="settings-bank">
          <header className="panel-head">
            <div>
              <h2 id="settings-bank">Bank balances</h2>
              <p className="muted small">
                Optional. See what each of the business’s bank accounts holds, read through
                SimpleFIN Bridge. Only you can see them, and the books never depend on them.
              </p>
            </div>
          </header>
          <div className="panel-body">
            <Link href="/bank" className="button secondary">
              {bankLink ? 'Open bank balances' : 'Connect a bank'}
            </Link>
          </div>
        </section>

        <VersionPanel notice={notice} timeZone={business.timezone} />
      </main>
    </AppShell>
  );
}
