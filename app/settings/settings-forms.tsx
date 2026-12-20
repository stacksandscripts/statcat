'use client';

import { useActionState } from 'react';
import {
  addTaxRateAction,
  removeLogoAction,
  saveDefaultTaxRateAction,
  saveFeaturesAction,
  saveInvoiceDetailsAction,
  saveInvoiceNumberingAction,
  saveSettingsAction,
  updateTaxRateAction,
  uploadLogoAction,
  type SettingsFormState,
} from './actions';
import {
  ACCENTS,
  CURRENCIES,
  FEATURES,
  DAY_END_HOURS,
  dayEndLabel,
  GRAMS_PER_OUNCE_OPTIONS,
  LOCALES,
  NAME_MAX,
  SHORT_NAME_MAX,
  type BusinessSettings,
} from '@/lib/settings/options';
import type { SettingsLocks } from '@/lib/settings/business';
import type { TaxRate } from '@/lib/settings/tax-rates';
import { ConfirmAction } from '@/components/confirm-action';
import { logoForUpload } from '@/components/logo-png';
import { useKeptForm } from '@/components/use-kept-form';
import { FieldError } from '@/components/field-error';

const EMPTY: SettingsFormState = {};

function Feedback({ state }: { state: SettingsFormState }) {
  return (
    <>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.notice ? (
        <p className="notice" role="status">
          {state.notice}
        </p>
      ) : null}
    </>
  );
}

function SettingsFieldError({ state, name }: { state: SettingsFormState; name: string }) {
  return <FieldError message={state.fieldErrors?.[name]} name={name} />;
}

/**
 * The settings, in one form. A setting the database has fixed is shown, and
 * sent back unchanged, with the reason beside it, rather than offered and
 * then refused.
 */
export function SettingsForm({
  settings,
  locks,
  timezones,
}: {
  settings: BusinessSettings;
  locks: SettingsLocks;
  timezones: readonly string[];
}) {
  const { state, pending, form } = useKeptForm(saveSettingsAction, EMPTY);
  // A new version after each save, so the form is built afresh from what was stored.
  return (
    <form
      key={settings.version}
      {...form}
      aria-busy={pending}
      className="entry-form settings-form"
      aria-label="Business settings"
    >
      <input type="hidden" name="version" value={settings.version} />

      <fieldset className="entry-fieldset">
        <legend>Name</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="settings-name">Business name</label>
            <input
              id="settings-name"
              name="name"
              defaultValue={settings.name}
              maxLength={NAME_MAX}
              required
              disabled={pending}
              aria-describedby="settings-name-help"
            />
            <p id="settings-name-help" className="muted small">
              In the menu, on sign-in, and at the top of every export and PDF.
            </p>
            <SettingsFieldError state={state} name="name" />
          </div>
          <div className="field">
            <label htmlFor="settings-short-name">Short name (optional)</label>
            <input
              id="settings-short-name"
              name="shortName"
              defaultValue={settings.shortName ?? ''}
              maxLength={SHORT_NAME_MAX}
              disabled={pending}
              aria-describedby="settings-short-name-help"
            />
            <p id="settings-short-name-help" className="muted small">
              For tight spots: the browser tab, the phone header and a home-screen icon. Left empty,
              the full name is used.
            </p>
            <SettingsFieldError state={state} name="shortName" />
          </div>
        </div>
      </fieldset>

      <fieldset className="entry-fieldset">
        <legend>Money and time</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="settings-currency">Currency</label>
            <select
              id="settings-currency"
              name="currency"
              defaultValue={settings.currency}
              disabled={pending || locks.currency}
              aria-describedby="settings-currency-help"
            >
              {CURRENCIES.map((currency) => (
                <option key={currency.code} value={currency.code}>
                  {currency.code} · {currency.label}
                </option>
              ))}
            </select>
            {locks.currency ? (
              <input type="hidden" name="currency" value={settings.currency} />
            ) : null}
            <p id="settings-currency-help" className="muted small">
              {locks.currency
                ? 'Fixed: money is already recorded in it, and changing it would relabel every amount.'
                : 'Choose before recording any money. It is fixed once the first amount is saved.'}
            </p>
            <SettingsFieldError state={state} name="currency" />
          </div>
          <div className="field">
            <label htmlFor="settings-locale">Number format</label>
            <select
              id="settings-locale"
              name="locale"
              defaultValue={settings.locale}
              disabled={pending}
              aria-describedby="settings-locale-help"
            >
              {LOCALES.map((locale) => (
                <option key={locale.code} value={locale.code}>
                  {locale.label}
                </option>
              ))}
            </select>
            <p id="settings-locale-help" className="muted small">
              Where the currency sign goes and how thousands are grouped.
            </p>
            <SettingsFieldError state={state} name="locale" />
          </div>
          <div className="field">
            <label htmlFor="settings-timezone">Timezone</label>
            <select
              id="settings-timezone"
              name="timezone"
              defaultValue={settings.timezone}
              disabled={pending}
              aria-describedby="settings-timezone-help"
            >
              {timezones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
            <p id="settings-timezone-help" className="muted small">
              Decides which day “today” is, and the times shown beside entries.
            </p>
            <SettingsFieldError state={state} name="timezone" />
          </div>
          <div className="field">
            <label htmlFor="settings-day-ends">The day ends at</label>
            <select
              id="settings-day-ends"
              name="dayEndsHour"
              defaultValue={String(settings.dayEndsHour)}
              disabled={pending}
              aria-describedby="settings-day-ends-help"
            >
              {DAY_END_HOURS.map((hour) => (
                <option key={hour} value={String(hour)}>
                  {dayEndLabel(hour)}
                </option>
              ))}
            </select>
            <p id="settings-day-ends-help" className="muted small">
              For a business open past midnight. At 6:00 am, a sale entered at 4 am still belongs to
              the night before.
            </p>
            <SettingsFieldError state={state} name="dayEndsHour" />
          </div>
        </div>
      </fieldset>

      <fieldset className="entry-fieldset">
        <legend>Weight</legend>
        <div className="fields">
          <div className="field wide">
            <label htmlFor="settings-ounce">Grams in an ounce</label>
            <select
              id="settings-ounce"
              name="gramsPerOunce"
              defaultValue={String(settings.gramsPerOunce)}
              disabled={pending || locks.gramsPerOunce}
              aria-describedby="settings-ounce-help"
            >
              {GRAMS_PER_OUNCE_OPTIONS.map((option) => (
                <option key={option.value} value={String(option.value)}>
                  {option.label}
                </option>
              ))}
            </select>
            {locks.gramsPerOunce ? (
              <input type="hidden" name="gramsPerOunce" value={String(settings.gramsPerOunce)} />
            ) : null}
            <p id="settings-ounce-help" className="muted small">
              {locks.gramsPerOunce
                ? 'Fixed: sizes and stock are already recorded in grams worked out from it.'
                : 'Ounces are this many grams, and a pound sixteen of them, wherever a product type uses ounces or pounds. Fixed once a weight size or weighed stock is recorded.'}
            </p>
            <SettingsFieldError state={state} name="gramsPerOunce" />
          </div>
        </div>
      </fieldset>

      <fieldset className="entry-fieldset">
        <legend>Accent colour</legend>
        <div className="accent-choices" role="radiogroup" aria-label="Accent colour">
          {ACCENTS.map((accent) => (
            <label key={accent.value} className="accent-choice">
              <input
                type="radio"
                name="accent"
                value={accent.value}
                defaultChecked={settings.accent === accent.value}
                disabled={pending}
              />
              <span className="accent-swatch" data-swatch={accent.value} aria-hidden="true" />
              <span>{accent.label}</span>
            </label>
          ))}
        </div>
        <SettingsFieldError state={state} name="accent" />
      </fieldset>

      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save settings'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/**
 * Which parts of the app the business uses. A feature switched off loses its
 * menu link and its pages, and takes no new entries; what it recorded stays
 * in reports, search and corrections. Credit and Loans stay on while money is
 * owed on them, and are shown fixed with the reason.
 */
export function FeaturesForm({
  settings,
  locks,
}: {
  settings: BusinessSettings;
  locks: SettingsLocks;
}) {
  const { state, pending, form } = useKeptForm(saveFeaturesAction, EMPTY);

  if (settings.version === 0) {
    return <p className="muted">Save the business settings once, then choose features here.</p>;
  }

  const fixedOn: Partial<Record<(typeof FEATURES)[number]['key'], string>> = {
    ...(locks.creditOpen && settings.features.credit
      ? { credit: 'On while a credit sale is still owed. Settle or write it off first.' }
      : {}),
    ...(locks.loansOpen && settings.features.loans
      ? { loans: 'On while a loan is still owed. Settle or write it off first.' }
      : {}),
  };

  return (
    <form
      key={settings.version}
      {...form}
      aria-busy={pending}
      className="entry-form settings-form"
      aria-label="Features"
    >
      <input type="hidden" name="version" value={settings.version} />
      <fieldset className="entry-fieldset">
        <legend className="visually-hidden">Features in use</legend>
        <ul className="feature-choices" role="list">
          {FEATURES.map((feature) => {
            const fixed = fixedOn[feature.key];
            const id = `settings-feature-${feature.key}`;
            return (
              <li key={feature.key} className="feature-choice">
                <input
                  id={id}
                  type="checkbox"
                  name={`feature-${feature.key}`}
                  defaultChecked={settings.features[feature.key]}
                  disabled={pending || fixed !== undefined}
                  aria-describedby={`${id}-help`}
                />
                {fixed ? <input type="hidden" name={`feature-${feature.key}`} value="on" /> : null}
                <label htmlFor={id}>{feature.label}</label>
                <p id={`${id}-help`} className="muted small">
                  {fixed ?? feature.hint}
                </p>
              </li>
            );
          })}
        </ul>
        <p className="muted small">
          Credit sales and delivery checks are of products, so Credit and Delivery checks need
          Products &amp; stock. Switching a feature off keeps everything it recorded in reports,
          search and corrections.
        </p>
      </fieldset>
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save features'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/** The invoice number series: its prefix and first number. */
export function InvoiceNumberingForm({
  settings,
  nextNumber,
}: {
  settings: BusinessSettings;
  /** The number the next invoice will take, as things stand. */
  nextNumber: string;
}) {
  const { state, pending, form } = useKeptForm(saveInvoiceNumberingAction, EMPTY);

  if (settings.version === 0) {
    return <p className="muted">Save the business settings once, then set invoice numbers here.</p>;
  }

  return (
    <form
      key={settings.version}
      {...form}
      aria-busy={pending}
      className="entry-form settings-form"
      aria-label="Invoice numbers"
    >
      <input type="hidden" name="version" value={settings.version} />
      <div className="fields">
        <div className="field">
          <label htmlFor="settings-invoice-prefix">Prefix</label>
          <input
            id="settings-invoice-prefix"
            name="invoicePrefix"
            defaultValue={settings.invoicePrefix}
            maxLength={12}
            disabled={pending}
            aria-describedby="settings-invoice-prefix-help"
          />
          <p id="settings-invoice-prefix-help" className="muted small">
            Up to twelve characters, or none.
          </p>
          <FieldError message={state.fieldErrors?.invoicePrefix} />
        </div>
        <div className="field">
          <label htmlFor="settings-invoice-start">First number</label>
          <input
            id="settings-invoice-start"
            name="invoiceStart"
            inputMode="numeric"
            defaultValue={settings.invoiceStart}
            required
            disabled={pending}
            aria-describedby="settings-invoice-start-help"
          />
          <p id="settings-invoice-start-help" className="muted small">
            Numbers only go up: a number already given is never given again.
          </p>
          <FieldError message={state.fieldErrors?.invoiceStart} />
        </div>
      </div>
      <p className="muted small">
        The next invoice will be <strong>{nextNumber}</strong>. One series runs across every shop.
      </p>
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save invoice numbers'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

const DETAIL_FIELDS = [
  {
    name: 'legalName',
    label: 'Legal name',
    help: 'If the business trades under another name. Left empty, invoices use the business name.',
    max: 120,
    wide: true,
  },
  { name: 'address', label: 'Address', help: 'Printed under the name.', max: 400, long: true },
  { name: 'phone', label: 'Phone', max: 40 },
  { name: 'email', label: 'Email', max: 120, type: 'email' },
  {
    name: 'taxNumber',
    label: 'Tax or registration number',
    help: 'A VAT, GST, EIN or company number, as invoices need to show it.',
    max: 40,
  },
  {
    name: 'paymentInstructions',
    label: 'How to pay',
    help: 'Bank details or who to make cheques out to. Printed on credit invoices.',
    max: 1000,
    long: true,
  },
  {
    name: 'invoiceFooter',
    label: 'Closing note',
    help: 'A line at the foot of every invoice, such as a thank you or late-payment terms.',
    max: 500,
    long: true,
  },
] as const;

/** Who the business is on an invoice it sends. */
export function InvoiceDetailsForm({ settings }: { settings: BusinessSettings }) {
  const { state, pending, form } = useKeptForm(saveInvoiceDetailsAction, EMPTY);

  if (settings.version === 0) {
    return <p className="muted">Save the business settings once, then set invoice details here.</p>;
  }

  return (
    <form
      key={settings.version}
      {...form}
      aria-busy={pending}
      className="entry-form settings-form"
      aria-label="Invoice details"
    >
      <input type="hidden" name="version" value={settings.version} />
      <div className="fields party-details">
        {DETAIL_FIELDS.map((field) => {
          const id = `settings-invoice-${field.name}`;
          const value = settings.invoiceDetails[field.name] ?? '';
          const help = 'help' in field ? field.help : undefined;
          return (
            <div
              key={field.name}
              className={'long' in field || 'wide' in field ? 'field wide' : 'field'}
            >
              <label htmlFor={id}>{field.label}</label>
              {'long' in field ? (
                <textarea
                  id={id}
                  name={field.name}
                  defaultValue={value}
                  maxLength={field.max}
                  rows={3}
                  disabled={pending}
                  aria-describedby={help ? `${id}-help` : undefined}
                />
              ) : (
                <input
                  id={id}
                  name={field.name}
                  type={'type' in field ? field.type : 'text'}
                  defaultValue={value}
                  maxLength={field.max}
                  disabled={pending}
                  aria-describedby={help ? `${id}-help` : undefined}
                />
              )}
              {help ? (
                <p id={`${id}-help`} className="muted small">
                  {help}
                </p>
              ) : null}
              <FieldError message={state.fieldErrors?.[field.name]} />
            </div>
          );
        })}
      </div>
      <p className="muted small">
        An invoice keeps the details it was issued with, so changing these never alters one already
        sent.
      </p>
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save invoice details'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/**
 * Sales tax (migration 0016): the rate a new invoice starts with, each rate
 * the business charges, and a new one. An issued invoice keeps the rate it
 * was issued at, so these can change freely.
 */
export function TaxRatesForm({
  settings,
  rates,
}: {
  settings: BusinessSettings;
  rates: readonly TaxRate[];
}) {
  const { state, pending, form } = useKeptForm(saveDefaultTaxRateAction, EMPTY);
  const active = rates.filter((rate) => rate.isActive);
  // The stored default stays on offer even if it has since been switched off.
  const current = rates.find((rate) => rate.id === settings.defaultTaxRateId);
  const choices = current && !current.isActive ? [...active, current] : active;

  return (
    <div className="tax-rates">
      {rates.length > 0 ? (
        <ul className="tax-rate-list" aria-label="Sales tax rates">
          {rates.map((rate) => (
            <li key={`${rate.id}-${rate.version}`}>
              <TaxRateRow rate={rate} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No sales tax yet. Add the rate you charge below.</p>
      )}

      <AddTaxRateForm />

      {rates.length > 0 && settings.version === 0 ? (
        <p className="muted small">
          Save the business settings once to choose the tax a new invoice starts with, and whether
          product prices include tax.
        </p>
      ) : null}
      {rates.length > 0 && settings.version > 0 ? (
        <form
          key={settings.version}
          {...form}
          aria-busy={pending}
          className="entry-form settings-form"
          aria-label="Sales tax choices"
        >
          <input type="hidden" name="version" value={settings.version} />
          <div className="fields">
            <div className="field">
              <label htmlFor="settings-default-tax">New invoices start with</label>
              <select
                id="settings-default-tax"
                name="defaultTaxRateId"
                defaultValue={settings.defaultTaxRateId ?? ''}
                disabled={pending}
              >
                <option value="">No sales tax</option>
                {choices.map((rate) => (
                  <option key={rate.id} value={rate.id}>
                    {rate.name} ({rate.percent}%){rate.isActive ? '' : ', switched off'}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="settings-prices-include-tax">Prices</label>
              <select
                id="settings-prices-include-tax"
                name="pricesIncludeTax"
                defaultValue={settings.pricesIncludeTax ? 'included' : 'added'}
                aria-describedby="settings-prices-include-tax-help"
                disabled={pending}
              >
                <option value="added">Have the tax added on top</option>
                <option value="included">Already include the tax</option>
              </select>
              <p id="settings-prices-include-tax-help" className="muted small">
                For sales off an invoice that charge a tax: products whose type charges one, and
                sales without stock. Sales already recorded keep the tax they had.
              </p>
            </div>
          </div>
          <div className="form-actions">
            <button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save tax choices'}
            </button>
          </div>
          <Feedback state={state} />
        </form>
      ) : null}
    </div>
  );
}

function TaxRateRow({ rate }: { rate: TaxRate }) {
  const { state, pending, form } = useKeptForm(updateTaxRateAction, EMPTY);
  const id = `tax-rate-${rate.id}`;
  return (
    <form
      {...form}
      aria-busy={pending}
      className="entry-form tax-rate-row"
      aria-label={`Sales tax ${rate.name}`}
    >
      <input type="hidden" name="id" value={rate.id} />
      <input type="hidden" name="version" value={rate.version} />
      <div className="fields">
        <div className="field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            name="name"
            defaultValue={rate.name}
            maxLength={40}
            required
            disabled={pending}
          />
          <SettingsFieldError state={state} name="name" />
        </div>
        <div className="field">
          <label htmlFor={`${id}-percent`}>Percent</label>
          <input
            id={`${id}-percent`}
            name="percent"
            inputMode="decimal"
            defaultValue={String(rate.percent)}
            required
            disabled={pending}
          />
          <SettingsFieldError state={state} name="percent" />
        </div>
        <div className="field field-check">
          <label htmlFor={`${id}-active`}>
            <input
              id={`${id}-active`}
              type="checkbox"
              name="isActive"
              defaultChecked={rate.isActive}
              disabled={pending}
            />{' '}
            Charged
          </label>
        </div>
      </div>
      <div className="form-actions">
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Saving…' : 'Save tax rate'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

function AddTaxRateForm() {
  const { state, pending, form } = useKeptForm(addTaxRateAction, EMPTY);
  return (
    <form
      key={state.notice ?? ''}
      {...form}
      aria-busy={pending}
      className="entry-form tax-rate-row"
      aria-label="Add a sales tax"
    >
      <div className="fields">
        <div className="field">
          <label htmlFor="tax-rate-new-name">Tax name</label>
          <input
            id="tax-rate-new-name"
            name="name"
            maxLength={40}
            placeholder="State sales tax"
            required
            disabled={pending}
          />
          <SettingsFieldError state={state} name="name" />
        </div>
        <div className="field">
          <label htmlFor="tax-rate-new-percent">Percent</label>
          <input
            id="tax-rate-new-percent"
            name="percent"
            inputMode="decimal"
            placeholder="8.875"
            required
            disabled={pending}
          />
          <SettingsFieldError state={state} name="percent" />
        </div>
      </div>
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Adding…' : 'Add tax'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/** Uploading a logo, or taking it down. */
export function LogoForm({ version, hasLogo }: { version: number; hasLogo: boolean }) {
  const [state, upload, uploading] = useActionState(
    async (previous: SettingsFormState, formData: FormData) => {
      // A WebP logo goes up as a PNG, so the PDFs can draw it too.
      const file = formData.get('logo');
      if (file instanceof File && file.size > 0) formData.set('logo', await logoForUpload(file));
      return uploadLogoAction(previous, formData);
    },
    EMPTY,
  );
  const [removed, remove, removing] = useActionState(removeLogoAction, EMPTY);
  const pending = uploading || removing;

  if (version === 0) {
    return <p className="muted">Save the business settings once, then add a logo here.</p>;
  }

  return (
    <div className="settings-logo">
      <form action={upload} aria-busy={uploading} aria-label="Upload a logo" className="entry-form">
        <input type="hidden" name="version" value={version} />
        <div className="field">
          <label htmlFor="settings-logo-file">{hasLogo ? 'Replace the logo' : 'Logo image'}</label>
          <input
            id="settings-logo-file"
            name="logo"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            required
            disabled={pending}
            aria-describedby="settings-logo-help"
          />
          <p id="settings-logo-help" className="muted small">
            PNG, JPEG or WebP, up to 512 KB. A square image works best. A WebP image is saved as a
            PNG, so it prints on reports and invoices too.
          </p>
          <SettingsFieldError state={state} name="logo" />
        </div>
        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {uploading ? 'Uploading…' : 'Upload logo'}
          </button>
        </div>
        <Feedback state={state} />
      </form>
      {hasLogo ? (
        <div>
          <ConfirmAction
            trigger="Remove logo"
            triggerClassName="ghost"
            title="Remove the logo?"
            confirm="Remove the logo"
            cancel="Keep the logo"
            action={remove}
            pending={removing}
            disabled={pending}
            formLabel="Remove the logo"
            fields={<input type="hidden" name="version" value={version} />}
          >
            <p>The business’s initial is shown in its place.</p>
            <p className="muted small">You can upload a logo again at any time.</p>
          </ConfirmAction>
          <Feedback state={removed} />
        </div>
      ) : null}
    </div>
  );
}
