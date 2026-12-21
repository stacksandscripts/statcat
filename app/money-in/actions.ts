'use server';

import { revalidatePath } from 'next/cache';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { addMoneyIn, voidMoneyIn } from '@/lib/revenue/money-in';
import { moneyInInput, voidInput } from '@/lib/revenue/schemas';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusalText } from '@/lib/revenue/errors';
import { fieldErrorsFrom } from '@/lib/form-errors';

/**
 * Server actions for money in that is not a sale (migration 0044). Each
 * authorizes for itself; the database keeps an entry fixed once written.
 */

const NOT_ALLOWED = 'Only an administrator or the owner records money in that is not a sale.';

function explain(error: unknown): FormState {
  const refused = refusalText(error, 'entry');
  if (refused) return { error: refused };
  throw error;
}

/** Money in moves its own page and profit and loss. */
function revalidate(): void {
  revalidatePath('/money-in');
  revalidatePath('/profit');
}

export async function saveMoneyIn(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('money-in:write');
  if (!auth.ok) return { error: NOT_ALLOWED };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = moneyInInput.safeParse({
    businessDate: formData.get('businessDate'),
    kind: formData.get('kind'),
    amountCents: formData.get('amount'),
    categoryId: formData.get('categoryId') ?? '',
    payeeId: formData.get('payeeId') ?? '',
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addMoneyIn(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function voidMoneyInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('money-in:write');
  if (!auth.ok) return { error: NOT_ALLOWED };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = voidInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await voidMoneyIn(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.reason,
    );
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}
