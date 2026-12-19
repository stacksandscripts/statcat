'use server';

import { featureRefusal } from '@/lib/features';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { addDeferredPayment, addDeferredSale, writeOffDeferredSale } from '@/lib/revenue/mutations';

import { addBuyer } from '@/lib/revenue/buyers';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  EntryInAnotherShopError,
  LedgerRefusalError,
  REOPEN_FIRST,
  editConflict,
} from '@/lib/revenue/errors';
import { alreadyListed } from '@/lib/revenue/reference-messages';
import {
  deferredPaymentInput,
  buyerInput,
  deferredSaleInput,
  voidInput,
} from '@/lib/revenue/schemas';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for the credit ledger.
 *
 * Each authorizes for itself rather than trusting the page that rendered the
 * form. The wording differs from the daily workflow's on purpose: the failures
 * here are about a debt, and "reload the day" would be the wrong instruction.
 */

function fieldErrorsFrom(error: z.ZodError): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    fieldErrors[key] ??= issue.message;
  }
  return { fieldErrors };
}

function explain(error: unknown): FormState {
  if (error instanceof EntryInAnotherShopError) return { error: error.message };
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('entry'),
    };
  }
  if (error instanceof ClosedPeriodError) {
    return { error: `${error.message} ${REOPEN_FIRST}` };
  }

  // The ledger's own refusals, identified by their SQLSTATE in
  // translateDatabaseError rather than by phrases in the message: repricing
  // below what had been paid matched no phrase and reached the person as an
  // error page, and a reworded trigger would have done the same to the rest.
  if (error instanceof LedgerRefusalError) return { error: error.message };
  throw error;
}

/** Everything the ledger touches, plus the day a payment lands on. */
function revalidate(businessDate?: string): void {
  revalidatePath('/deferred');
  revalidatePath('/stock');
  revalidatePath('/');
  revalidatePath('/reports');
  if (businessDate) revalidatePath(`/days/${businessDate}`);
}

/**
 * Puts a buyer on the list.
 *
 * Gated on revenue:write, which grants nothing new: until now anyone recording
 * a credit sale created buyers implicitly by typing a name. This only makes the
 * act deliberate, which is what stops one person becoming three debtors.
 */
export async function saveBuyer(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'add a buyer') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = buyerInput.safeParse({ name: formData.get('name') });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const added = await addBuyer(auth.principal, inShop.shop.id, parsed.data.name);
    revalidate();
    return added.created
      ? { ok: true }
      : { error: alreadyListed(parsed.data.name, added.mergedInto) };
  } catch (error) {
    return explain(error);
  }
}

export async function saveDeferredSale(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record credit sales') };
  const off = await featureRefusal('credit');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = deferredSaleInput.safeParse({
    businessDate: formData.get('businessDate'),
    buyerId: formData.get('buyerId'),
    productId: formData.get('productId'),
    variantId: formData.get('variantId'),
    sizeId: formData.get('sizeId'),
    quantity: formData.get('quantity'),
    unitPriceCents: formData.get('unitPrice'),
    weight: formData.get('weight'),
    pricePerUnitCents: formData.get('pricePerUnit'),
    discount: formData.get('discount'),
    dueDate: formData.get('dueDate'),
    notes: formData.get('notes'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addDeferredSale(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }

  revalidate(parsed.data.businessDate);
  return { ok: true };
}

export async function saveDeferredPayment(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record payments') };
  const off = await featureRefusal('credit');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = deferredPaymentInput.safeParse({
    saleId: formData.get('saleId'),
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    notes: formData.get('notes'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addDeferredPayment(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }

  revalidate(parsed.data.businessDate);
  return { ok: true };
}

/**
 * Gives up on collecting a debt.
 *
 * Deliberately not voiding. The sale was real and the goods did leave, so
 * whatever was collected stays counted as revenue; only the remaining balance
 * stops being chased.
 */

export async function writeOffSale(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('credit:write_off');
  if (!auth.ok) return { error: refusal(auth, 'credit:write_off', 'write off debts') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = voidInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  const businessDate = String(formData.get('businessDate') ?? '');
  try {
    await writeOffDeferredSale(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.reason,
      businessDate,
    );
  } catch (error) {
    return explain(error);
  }

  revalidate(businessDate);
  return { ok: true };
}
