'use client';

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { checkCodeAction, completeWelcomeAction, type WelcomeState } from './actions';
import {
  CATEGORY_NAME_MAX,
  OWNER_NAME_MAX,
  WELCOME_MAX_CATEGORIES,
  WELCOME_MAX_LINES,
  WELCOME_MAX_SHOPS,
  WELCOME_STEPS,
  type WelcomeStep,
} from '@/lib/setup/welcome-limits';
import { LINE_NAME_MAX, SHOP_NAME_MAX } from '@/lib/shops/limits';
import { FEATURES, NAME_MAX } from '@/lib/settings/options';
import { CATEGORY_SETS } from '@/lib/setup/category-sets';

const START: WelcomeState = { seq: 0 };

const TITLES: Record<WelcomeStep, { title: string; lede: string }> = {
  code: {
    title: 'Setup code',
    lede: 'The code shown on the install machine when the install finished. It proves this is the business’s own setup.',
  },
  business: {
    title: 'The business',
    lede: 'What it is called, the money it counts in and the clock its days run on.',
  },
  owner: {
    title: 'Your account',
    lede: 'You will be the owner: the one account that can change the business, its shops and everyone’s access.',
  },
  shops: {
    title: 'Shops',
    lede: 'Where the business trades. If a shop counts its till in parts, list them as lines; leave it empty for one figure a day.',
  },
  features: {
    title: 'What you track',
    lede: 'The parts of the app this business uses. Counter revenue, expenses and reports are always on; the rest can change later on Settings.',
  },
  categories: {
    title: 'Spending',
    lede: 'The categories expenses are filed under. Start from a set and edit it, or type your own. Optional: they can be added later, on the Lists page.',
  },
};

const SHORT: Record<WelcomeStep, string> = {
  code: 'Code',
  business: 'Business',
  owner: 'Account',
  shops: 'Shops',
  features: 'Track',
  categories: 'Spending',
};

interface Choice {
  readonly code: string;
  readonly label: string;
}

/**
 * The setup, one step at a time, in one form.
 *
 * Every step's fields stay in the form while hidden, so the last step sends
 * them all at once and nothing is saved until then. The form submits through
 * onSubmit rather than `action`, so React does not clear what was typed when
 * the server refuses something; the step with the refusal is shown again.
 */
export function WelcomeForm({
  currencies,
  timezones,
  defaults,
}: {
  currencies: readonly Choice[];
  timezones: readonly string[];
  defaults: { readonly currency: string; readonly timezone: string };
}) {
  const [checked, check, checking] = useActionState(checkCodeAction, START);
  const [saved, save, saving] = useActionState(completeWelcomeAction, START);
  const pending = checking || saving;

  const [step, setStep] = useState(0);
  const [reply, setReply] = useState<WelcomeState>(START);
  const [seen, setSeen] = useState({ checked, saved });
  // A new reply moves to the step it names. Done while rendering, as React
  // suggests for state that follows a changed value.
  if (checked !== seen.checked || saved !== seen.saved) {
    const latest = checked !== seen.checked ? checked : saved;
    setSeen({ checked, saved });
    setReply(latest);
    if (latest.step) setStep(WELCOME_STEPS.indexOf(latest.step));
  }

  const [shops, setShops] = useState<number[]>([0]);
  const categoriesBox = useRef<HTMLTextAreaElement>(null);
  const payCategoryBox = useRef<HTMLInputElement>(null);
  const stockCategoriesBox = useRef<HTMLTextAreaElement>(null);
  const [categorySet, setCategorySet] = useState<string | null>(null);

  /** Fills the categories box from a set, or empties it; the box stays editable. */
  function fillCategories(key: string | null) {
    const box = categoriesBox.current;
    if (!box) return;
    const set = CATEGORY_SETS.find((each) => each.key === key);
    box.value = set ? set.categories.join('\n') : '';
    if (payCategoryBox.current) payCategoryBox.current.value = set ? set.payCategory : '';
    if (stockCategoriesBox.current) {
      stockCategoriesBox.current.value = set ? set.stockCategories.join('\n') : '';
    }
    setCategorySet(key);
    // Focus would leave the caret, and so the view, at the last row.
    box.setSelectionRange(0, 0);
    box.focus();
    box.scrollTop = 0;
  }
  const nextShop = useRef(1);

  const current = WELCOME_STEPS[step]!;
  const last = step === WELCOME_STEPS.length - 1;
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(false);
  // Each new step is announced by moving focus to its heading; not on the
  // page's first paint, where the code field takes it.
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return;
    }
    heading.current?.focus();
  }, [step]);

  const errors = reply.fieldErrors ?? {};
  const field = (name: string) =>
    errors[name]
      ? { 'aria-invalid': true as const, 'aria-describedby': `welcome-${name}-error` }
      : {};
  const fieldError = (name: string) =>
    errors[name] ? (
      <p className="error" id={`welcome-${name}-error`}>
        {errors[name]}
      </p>
    ) : null;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fieldset = form.querySelector<HTMLFieldSetElement>(`fieldset[data-step="${current}"]`);
    const invalid = Array.from(fieldset?.elements ?? []).find(
      (element): element is HTMLInputElement =>
        'checkValidity' in element && !(element as HTMLInputElement).checkValidity(),
    );
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    const formData = new FormData(form);
    if (current === 'code') startTransition(() => check(formData));
    else if (!last) {
      setReply(START);
      setStep(step + 1);
    } else startTransition(() => save(formData));
  }

  function addShop() {
    setShops((list) => [...list, nextShop.current++]);
  }

  function removeShop(id: number) {
    setShops((list) => list.filter((shop) => shop !== id));
  }

  return (
    <div className="signin-form welcome-form">
      <ol className="welcome-steps" aria-label="Setup steps">
        {WELCOME_STEPS.map((name, index) => (
          <li
            key={name}
            className="welcome-step"
            data-state={index < step ? 'done' : index === step ? 'current' : 'todo'}
            aria-current={index === step ? 'step' : undefined}
          >
            <span className="welcome-step-number" aria-hidden="true">
              {index + 1}
            </span>
            <span className="welcome-step-name">{SHORT[name]}</span>
          </li>
        ))}
      </ol>

      <h2 ref={heading} tabIndex={-1} className="welcome-title">
        <span className="visually-hidden">
          Step {step + 1} of {WELCOME_STEPS.length}:{' '}
        </span>
        {TITLES[current].title}
      </h2>
      <p className="signin-lede">{TITLES[current].lede}</p>

      <form
        className="auth-form welcome-fields"
        aria-label="Set up the business"
        noValidate
        onSubmit={onSubmit}
        aria-busy={pending}
      >
        {reply.error ? (
          <p className="error" role="alert">
            {reply.error}
          </p>
        ) : null}

        <fieldset data-step="code" hidden={current !== 'code'} disabled={pending}>
          <legend className="visually-hidden">Setup code</legend>
          <label htmlFor="welcome-code">Setup code</label>
          <input
            id="welcome-code"
            name="code"
            className="welcome-code"
            required
            autoFocus
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={40}
            placeholder="XXXX-XXXX-XXXX"
            {...field('code')}
          />
          {/* The code is checked on its own, so its refusal is announced here. */}
          {errors.code ? (
            <p className="error" id="welcome-code-error" role="alert">
              {errors.code}
            </p>
          ) : null}
          <p className="welcome-hint">
            Lost it? On the install machine, run <code>npm run setup -- code</code> for a new one.
          </p>
        </fieldset>

        <fieldset data-step="business" hidden={current !== 'business'} disabled={pending}>
          <legend className="visually-hidden">The business</legend>
          <label htmlFor="welcome-business-name">Business name</label>
          <input
            id="welcome-business-name"
            name="businessName"
            required
            maxLength={NAME_MAX}
            autoComplete="organization"
            {...field('businessName')}
          />
          {fieldError('businessName')}
          <label htmlFor="welcome-currency">Currency</label>
          <select
            id="welcome-currency"
            name="businessCurrency"
            required
            defaultValue={defaults.currency}
            {...field('businessCurrency')}
          >
            {currencies.map((currency) => (
              <option key={currency.code} value={currency.code}>
                {currency.label} ({currency.code})
              </option>
            ))}
          </select>
          {fieldError('businessCurrency')}
          <p className="welcome-hint">Fixed once any money is recorded.</p>
          <label htmlFor="welcome-timezone">Timezone</label>
          <select
            id="welcome-timezone"
            name="businessTimezone"
            required
            defaultValue={defaults.timezone}
            {...field('businessTimezone')}
          >
            {timezones.map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
          {fieldError('businessTimezone')}
        </fieldset>

        <fieldset data-step="owner" hidden={current !== 'owner'} disabled={pending}>
          <legend className="visually-hidden">Your account</legend>
          <label htmlFor="welcome-owner-name">Your name</label>
          <input
            id="welcome-owner-name"
            name="ownerName"
            required
            maxLength={OWNER_NAME_MAX}
            autoComplete="name"
            {...field('ownerName')}
          />
          {fieldError('ownerName')}
          <label htmlFor="welcome-owner-email">Email address</label>
          <input
            id="welcome-owner-email"
            name="ownerEmail"
            type="email"
            required
            maxLength={320}
            autoComplete="email"
            {...field('ownerEmail')}
          />
          {fieldError('ownerEmail')}
          <p className="welcome-hint">You sign in with it. Nothing is ever emailed.</p>
          <label htmlFor="welcome-owner-password">Password</label>
          <input
            id="welcome-owner-password"
            name="ownerPassword"
            type="password"
            required
            minLength={12}
            maxLength={256}
            autoComplete="new-password"
            {...field('ownerPassword')}
          />
          {fieldError('ownerPassword')}
          <p className="welcome-hint">
            At least 12 characters, and not the business’s or a shop’s name.
          </p>
          <label htmlFor="welcome-owner-password-confirm">Password again</label>
          <input
            id="welcome-owner-password-confirm"
            name="ownerPasswordConfirm"
            type="password"
            required
            maxLength={256}
            autoComplete="new-password"
            {...field('ownerPasswordConfirm')}
          />
          {fieldError('ownerPasswordConfirm')}
        </fieldset>

        <fieldset data-step="shops" hidden={current !== 'shops'} disabled={pending}>
          <legend className="visually-hidden">Shops</legend>
          <ol className="welcome-shops">
            {shops.map((id, index) => (
              <li key={id} className="welcome-shop">
                <div className="welcome-shop-head">
                  <label htmlFor={`welcome-shop-${id}-name`}>
                    {shops.length > 1 ? `Shop ${index + 1}` : 'Shop name'}
                  </label>
                  {shops.length > 1 ? (
                    <button
                      type="button"
                      className="ghost welcome-remove"
                      onClick={() => removeShop(id)}
                    >
                      Remove<span className="visually-hidden"> shop {index + 1}</span>
                    </button>
                  ) : null}
                </div>
                <input
                  id={`welcome-shop-${id}-name`}
                  name={`shop-${index}-name`}
                  required={index === 0}
                  maxLength={SHOP_NAME_MAX}
                  {...field(`shop-${index}-name`)}
                />
                {fieldError(`shop-${index}-name`)}
                <label htmlFor={`welcome-shop-${id}-lines`}>
                  Counter lines <span className="welcome-optional">optional, one per row</span>
                </label>
                <textarea
                  id={`welcome-shop-${id}-lines`}
                  name={`shop-${index}-lines`}
                  rows={3}
                  maxLength={WELCOME_MAX_LINES * (LINE_NAME_MAX + 2)}
                  {...field(`shop-${index}-lines`)}
                />
                {fieldError(`shop-${index}-lines`)}
              </li>
            ))}
          </ol>
          {shops.length < WELCOME_MAX_SHOPS ? (
            <button type="button" className="ghost welcome-add" onClick={addShop}>
              Add another shop
            </button>
          ) : null}
        </fieldset>

        <fieldset data-step="features" hidden={current !== 'features'} disabled={pending}>
          <legend className="visually-hidden">What you track</legend>
          <ul className="feature-choices" role="list">
            {FEATURES.map((feature) => (
              <li key={feature.key} className="feature-choice">
                <input
                  id={`welcome-feature-${feature.key}`}
                  type="checkbox"
                  name={`feature-${feature.key}`}
                  defaultChecked
                  aria-describedby={`welcome-feature-${feature.key}-help`}
                  {...field(`feature-${feature.key}`)}
                />
                <label htmlFor={`welcome-feature-${feature.key}`}>{feature.label}</label>
                <p id={`welcome-feature-${feature.key}-help`} className="muted small">
                  {feature.hint}
                </p>
              </li>
            ))}
          </ul>
          {fieldError('feature-credit')}
          {fieldError('feature-packs')}
          <p className="welcome-hint">
            Credit sales and delivery checks are of products, so Credit and Delivery checks need
            Products &amp; stock.
          </p>
        </fieldset>

        <fieldset data-step="categories" hidden={current !== 'categories'} disabled={pending}>
          <legend className="visually-hidden">Spending</legend>
          <div className="welcome-sets" role="group" aria-label="Start from a set">
            <span className="welcome-sets-label">Start from</span>
            {CATEGORY_SETS.map((set) => (
              <button
                key={set.key}
                type="button"
                className="secondary welcome-set"
                aria-pressed={categorySet === set.key}
                onClick={() => fillCategories(set.key)}
              >
                {set.label}
              </button>
            ))}
            <button
              type="button"
              className="ghost welcome-set"
              aria-pressed={categorySet === ''}
              onClick={() => fillCategories('')}
            >
              Start empty
            </button>
          </div>
          <label htmlFor="welcome-categories">
            Expense categories <span className="welcome-optional">optional, one per row</span>
          </label>
          <textarea
            ref={categoriesBox}
            id="welcome-categories"
            name="categories"
            rows={8}
            maxLength={WELCOME_MAX_CATEGORIES * (CATEGORY_NAME_MAX + 2)}
            {...field('categories')}
          />
          {fieldError('categories')}
          <label htmlFor="welcome-pay-category">
            Staff pay is filed under{' '}
            <span className="welcome-optional">optional, leave empty if you pay no one</span>
          </label>
          <input
            ref={payCategoryBox}
            id="welcome-pay-category"
            name="payCategory"
            type="text"
            autoComplete="off"
            maxLength={CATEGORY_NAME_MAX}
            {...field('payCategory')}
          />
          {fieldError('payCategory')}
          <p className="welcome-hint">
            An expense in this category names the person paid, and only you see who was paid what.
            Add the people later, on the Lists page.
          </p>
          <label htmlFor="welcome-stock-categories">
            Stock you buy is filed under{' '}
            <span className="welcome-optional">optional, one per row</span>
          </label>
          <textarea
            ref={stockCategoriesBox}
            id="welcome-stock-categories"
            name="stockCategories"
            rows={2}
            maxLength={WELCOME_MAX_CATEGORIES * (CATEGORY_NAME_MAX + 2)}
            aria-describedby="welcome-stock-categories-help"
            {...field('stockCategories')}
          />
          {fieldError('stockCategories')}
          <p id="welcome-stock-categories-help" className="welcome-hint">
            Profit and loss counts what is spent in these as the cost of the goods sold, not as a
            running cost. Change it later on the Lists page.
          </p>
        </fieldset>

        <div className="welcome-actions">
          {step > 0 ? (
            <button
              type="button"
              className="ghost welcome-back"
              disabled={pending}
              onClick={() => {
                setReply(START);
                setStep(step - 1);
              }}
            >
              Back
            </button>
          ) : null}
          <button type="submit" disabled={pending}>
            {current === 'code'
              ? checking
                ? 'Checking…'
                : 'Continue'
              : last
                ? saving
                  ? 'Setting up…'
                  : 'Open the books'
                : 'Continue'}
          </button>
        </div>
      </form>
    </div>
  );
}
