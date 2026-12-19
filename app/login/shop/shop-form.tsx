'use client';

import { useActionState } from 'react';
import { ShopChoice } from '@/components/shop-choice';
import type { Shop } from '@/lib/shops/shops';
import { chooseShopAction, type ChooseShopState } from './actions';

const INITIAL: ChooseShopState = {};

export function SignInShopForm({ next, shops }: { next: string; shops: readonly Shop[] }) {
  const [state, formAction, pending] = useActionState(chooseShopAction, INITIAL);

  return (
    <form action={formAction} className="auth-form" aria-label="Choose your shop">
      <input type="hidden" name="next" value={next} />

      <ShopChoice shops={shops} disabled={pending} />

      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}

      <button type="submit" disabled={pending}>
        {pending ? 'Opening…' : 'Continue'}
      </button>
    </form>
  );
}
