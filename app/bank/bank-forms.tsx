'use client';

import { useActionState, useEffect, useRef, startTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmAction } from '@/components/confirm-action';
import { useKeptForm } from '@/components/use-kept-form';
import {
  checkBalancesAction,
  connectBankAction,
  disconnectBankAction,
  setAccountHiddenAction,
  setAccountShopAction,
  type BankFormState,
} from './actions';

const EMPTY: BankFormState = {};

function Feedback({ state }: { state: BankFormState }) {
  return (
    <>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.notice ? (
        <p className="success" role="status">
          {state.notice}
        </p>
      ) : null}
    </>
  );
}

/** Pasting the setup token SimpleFIN Bridge gives for Statcat. */
export function ConnectBankForm() {
  const { state, pending, form } = useKeptForm(connectBankAction, EMPTY);
  const problem = state.fieldErrors?.token;
  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack bank-connect-form"
      aria-label="Connect a bank"
    >
      <div className="field wide">
        <label htmlFor="bank-token">Setup token</label>
        <textarea
          id="bank-token"
          name="token"
          rows={3}
          required
          spellCheck={false}
          autoComplete="off"
          disabled={pending}
          placeholder="Paste the long code from SimpleFIN Bridge"
          {...(problem ? { 'aria-invalid': true, 'aria-describedby': 'bank-token-error' } : {})}
        />
        {problem ? (
          <p className="error" id="bank-token-error">
            {problem}
          </p>
        ) : null}
        <p className="muted small">
          A token works once. Statcat trades it for read-only access and keeps that encrypted.
        </p>
      </div>
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Connecting…' : 'Connect'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/** "Check now", and a check of its own when the figures are old. */
export function CheckBalancesForm({ stale, recent }: { stale: boolean; recent: boolean }) {
  const [state, action, pending] = useActionState(checkBalancesAction, EMPTY);
  const router = useRouter();
  const started = useRef(false);

  // Old figures are checked once on opening, without holding the page up.
  useEffect(() => {
    if (!stale || started.current) return;
    started.current = true;
    startTransition(() => action(new FormData()));
  }, [stale, action]);

  // The figures on the page come from the server; read them again.
  const seen = useRef(state);
  useEffect(() => {
    if (state !== seen.current) {
      seen.current = state;
      router.refresh();
    }
  }, [state, router]);

  return (
    <form
      action={action}
      aria-busy={pending}
      className="bank-check-form"
      aria-label="Check balances"
    >
      <button type="submit" className="secondary" disabled={pending || recent}>
        {pending ? 'Checking…' : 'Check now'}
      </button>
      {recent && !pending ? <span className="muted small">Checked within the hour</span> : null}
      <Feedback state={state} />
    </form>
  );
}

/** Hiding an account keeps it out of the total; showing it puts it back. */
export function HideAccountForm({
  account,
}: {
  account: { id: number; name: string; hidden: boolean };
}) {
  const [state, action, pending] = useActionState(setAccountHiddenAction, EMPTY);
  const label = account.hidden ? `Show ${account.name}` : `Hide ${account.name}`;
  return (
    <form action={action} aria-busy={pending} aria-label={label} className="bank-hide-form">
      <input type="hidden" name="id" value={account.id} />
      <input type="hidden" name="hidden" value={account.hidden ? 'false' : 'true'} />
      <button type="submit" className="ghost" disabled={pending} aria-label={label}>
        {pending ? 'Saving…' : account.hidden ? 'Show' : 'Hide'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export interface ShopOption {
  readonly id: number;
  readonly name: string;
  readonly tone: number;
  readonly retired: boolean;
}

/**
 * Which shop's money an account holds: one shop, or all of them. Saved as
 * soon as it is chosen. The list holds the trading shops and, if the account
 * is already in a retired one, that shop too, so saving unchanged changes
 * nothing.
 */
export function AccountShopForm({
  account,
  shops,
}: {
  account: { id: number; name: string; shopId: number | null; version: number };
  shops: readonly ShopOption[];
}) {
  const {
    state,
    pending,
    form,
    version: openedVersion,
  } = useKeptForm(setAccountShopAction, EMPTY, {
    version: account.version,
    values: String(account.shopId ?? 'all'),
  });
  const offered = shops.filter((shop) => !shop.retired || shop.id === account.shopId);
  const current = shops.find((shop) => shop.id === account.shopId);
  const problem = state.error ?? state.fieldErrors?.shop;
  return (
    <form
      // Drawn afresh from what was stored after each save: a select keeps the
      // choice it was first drawn with.
      key={`${account.version}:${account.shopId ?? 'all'}`}
      {...form}
      aria-busy={pending}
      className="bank-shop-form"
      aria-label={`Shop for ${account.name}`}
    >
      <input type="hidden" name="id" value={account.id} />
      <input type="hidden" name="version" value={openedVersion} />
      <span
        className="bank-shop-pick"
        data-tone={current?.tone}
        data-shared={current ? undefined : ''}
      >
        <select
          name="shop"
          defaultValue={account.shopId === null ? 'all' : String(account.shopId)}
          aria-label={`Shop for ${account.name}`}
          disabled={pending}
          onChange={(event) => event.currentTarget.form?.requestSubmit()}
          {...(problem ? { 'aria-invalid': true } : {})}
        >
          <option value="all">All shops</option>
          {offered.map((shop) => (
            <option key={shop.id} value={shop.id}>
              {shop.retired ? `${shop.name} (retired)` : shop.name}
            </option>
          ))}
        </select>
      </span>
      <button type="submit" className="visually-hidden" tabIndex={-1}>
        Save shop
      </button>
      {problem ? (
        <p className="error" role="alert">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

/** Ending the connection asks first: connecting again needs a new token. */
export function DisconnectBankForm({ linkId }: { linkId: number }) {
  const [state, action, pending] = useActionState(disconnectBankAction, EMPTY);
  return (
    <div className="bank-disconnect">
      <ConfirmAction
        trigger="Disconnect"
        title="Disconnect the bank?"
        confirm="Disconnect bank"
        cancel="Stay connected"
        action={action}
        pending={pending}
        fields={<input type="hidden" name="linkId" value={linkId} />}
        formLabel="Disconnect the bank"
      >
        <p>Statcat stops asking SimpleFIN for balances, and the figures here stop updating.</p>
        <p className="muted small">
          Connecting again takes a new setup token. Remove Statcat from your SimpleFIN Bridge
          account too, so the old access cannot be used.
        </p>
      </ConfirmAction>
      <Feedback state={state} />
    </div>
  );
}
