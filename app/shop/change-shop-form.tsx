'use client';

import { useActionState } from 'react';
import { ShopChoice } from '@/components/shop-choice';
import type { Shop } from '@/lib/shops/shops';
import { changeShopAction, type ChangeShopState } from './actions';

const INITIAL: ChangeShopState = {};

export function ChangeShopForm({
  shops,
  current,
}: {
  shops: readonly Shop[];
  current: Shop | null;
}) {
  const [state, formAction, pending] = useActionState(changeShopAction, INITIAL);

  return (
    <form action={formAction} className="auth-form" aria-label="Change shop">
      {/* The shop already in use is not offered: choosing it would change
          nothing, and leaving it out means the choice is always a change. */}
      <ShopChoice shops={shops} disabled={pending} exclude={current?.id} />

      <label htmlFor="password">Your password</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        disabled={pending}
      />

      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}

      <button type="submit" disabled={pending}>
        {pending ? 'Changing…' : current ? 'Change shop' : 'Continue'}
      </button>
    </form>
  );
}
