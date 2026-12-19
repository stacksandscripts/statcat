'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  BankError,
  checkBalances,
  connectBank,
  disconnectBank,
  setAccountHidden,
  setAccountShop,
} from '@/lib/bank/balances';
import { SimplefinError } from '@/lib/bank/simplefin';

/**
 * Connecting, checking, hiding and disconnecting bank balances. The owner's
 * (bank:read); the database refuses anyone else (SC074).
 */

export interface BankFormState {
  readonly error?: string;
  readonly notice?: string;
  readonly fieldErrors?: Record<string, string>;
}

const OWNER_ONLY = 'Only the owner can see or change bank balances.';

function explained(error: unknown): BankFormState {
  if (error instanceof BankError || error instanceof SimplefinError)
    return { error: error.message };
  throw error;
}

function done(): void {
  revalidatePath('/bank');
  revalidatePath('/settings');
}

export async function connectBankAction(
  _prev: BankFormState,
  formData: FormData,
): Promise<BankFormState> {
  await assertSameOrigin();
  const auth = await authorize('bank:read');
  if (!auth.ok) return { error: OWNER_ONLY };
  const token = formData.get('token');
  if (typeof token !== 'string' || token.trim() === '') {
    return { fieldErrors: { token: 'Paste the setup token from SimpleFIN Bridge.' } };
  }
  try {
    await connectBank(auth.principal, token);
  } catch (error) {
    if (error instanceof SimplefinError && error.kind === 'token') {
      return { fieldErrors: { token: error.message } };
    }
    return explained(error);
  }
  done();
  return { notice: 'Connected. The balances below are what SimpleFIN had just now.' };
}

export async function checkBalancesAction(
  _prev: BankFormState,
  _formData: FormData,
): Promise<BankFormState> {
  await assertSameOrigin();
  const auth = await authorize('bank:read');
  if (!auth.ok) return { error: OWNER_ONLY };
  let outcome;
  try {
    outcome = await checkBalances(auth.principal);
  } catch (error) {
    return explained(error);
  }
  done();
  switch (outcome) {
    case 'too_soon':
      return {
        notice: 'Checked within the last hour. SimpleFIN asks for no more than one check an hour.',
      };
    case 'not_connected':
      return { error: 'No bank is connected. Reload the page.' };
    case 'failed':
      return { error: 'The balances could not be checked. What SimpleFIN said is above.' };
    default:
      return { notice: 'Checked just now.' };
  }
}

const accountForm = z.object({
  id: z.coerce.number().int().positive(),
  hidden: z.enum(['true', 'false']),
});

export async function setAccountHiddenAction(
  _prev: BankFormState,
  formData: FormData,
): Promise<BankFormState> {
  await assertSameOrigin();
  const auth = await authorize('bank:read');
  if (!auth.ok) return { error: OWNER_ONLY };
  const parsed = accountForm.safeParse({ id: formData.get('id'), hidden: formData.get('hidden') });
  if (!parsed.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    await setAccountHidden(auth.principal, parsed.data.id, parsed.data.hidden === 'true');
  } catch (error) {
    return explained(error);
  }
  done();
  return {};
}

const shopForm = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  shop: z.union([z.literal('all'), z.coerce.number().int().positive()]),
});

/** Which shop's money an account holds: one shop, or every shop ("all"). */
export async function setAccountShopAction(
  _prev: BankFormState,
  formData: FormData,
): Promise<BankFormState> {
  await assertSameOrigin();
  const auth = await authorize('bank:read');
  if (!auth.ok) return { error: OWNER_ONLY };
  const parsed = shopForm.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    shop: formData.get('shop'),
  });
  if (!parsed.success) return { fieldErrors: { shop: 'Choose a shop from the list.' } };
  const { id, version, shop } = parsed.data;
  try {
    await setAccountShop(auth.principal, id, version, shop === 'all' ? null : shop);
  } catch (error) {
    return explained(error);
  }
  done();
  return { notice: 'Saved.' };
}

export async function disconnectBankAction(
  _prev: BankFormState,
  formData: FormData,
): Promise<BankFormState> {
  await assertSameOrigin();
  const auth = await authorize('bank:read');
  if (!auth.ok) return { error: OWNER_ONLY };
  const id = z.coerce.number().int().positive().safeParse(formData.get('linkId'));
  if (!id.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    await disconnectBank(auth.principal, id.data);
  } catch (error) {
    return explained(error);
  }
  done();
  return {
    notice:
      'Disconnected. Statcat will not ask SimpleFIN again. Also remove Statcat from your SimpleFIN Bridge account.',
  };
}
