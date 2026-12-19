'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  CorrectionRefusedError,
  EntryInAnotherShopError,
  EntryNotFoundAfterRetryError,
  LedgerRefusalError,
  REOPEN_FIRST,
} from '@/lib/revenue/errors';
import { addMoneyIn, voidMoneyIn } from '@/lib/revenue/money-in';
import { moneyInInput, voidInput } from '@/lib/revenue/schemas';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';

/**
 * Server actions for money in that is not revenue (migration 0044). Each
 * authorizes for itself; the database keeps an entry fixed once written.
 */

const NOT_ALLOWED = 'Only an administrator or the owner records money in that is not a sale.';

function fieldErrorsFrom(error: z.ZodError): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    fieldErrors[key] ??= issue.message;
  }
  return { fieldErrors };
}

function explain(error: unknown): FormState {
  if (
    error instanceof EntryInAnotherShopError ||
    error instanceof LedgerRefusalError ||
    error instanceof CorrectionRefusedError ||
    error instanceof EntryNotFoundAfterRetryError
  ) {
    return { error: error.message };
  }
  if (error instanceof ConcurrentEditError) {
    return {
      error:
        'Someone else changed this entry while you had it open. Reload the page before trying again.',
    };
  }
  if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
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
