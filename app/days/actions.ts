'use server';

import { featureRefusal } from '@/lib/features';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  addExpense,
  addBulkSale,
  addChargeSale,
  closePeriod,
  recordCounterRevenue,
  reopenPeriod,
} from '@/lib/revenue/mutations';

import {
  ConcurrentEditError,
  CorrectionRefusedError,
  EntryInAnotherShopError,
  refusalText,
} from '@/lib/revenue/errors';
import {
  closePeriodInput,
  counterRevenueInput,
  expenseInput,
  bulkSaleInput,
  chargeSaleInput,
  tillCheckInput,
  voidInput,
} from '@/lib/revenue/schemas';
import { recordTillCheck, voidTillCheck } from '@/lib/revenue/till-check';
import { shopForForm } from '@/lib/shops/current';
import { listRevenueLines } from '@/lib/revenue/lines';
import { readCounterLines } from '@/lib/revenue/line-amounts';
import { refusal } from '@/lib/auth/refusals';
import { fieldErrorsFrom } from '@/lib/form-errors';
import { centsToDecimal } from '@/lib/money';

/**
 * Server actions for the daily workflow.
 *
 * Each authorizes for itself rather than trusting the page that rendered the
 * form, and each translates a refusal into something the person can act on.
 * Anything unexpected is left to fail rather than being flattened into a
 * reassuring message.
 */

export interface FormState {
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
  readonly ok?: boolean;
}

/** Turns the domain errors into wording that says what to do next. */
function explain(error: unknown): FormState {
  const refused = refusalText(error, 'entry');
  if (refused) return { error: refused };
  throw error;
}

export async function saveCounterRevenue(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record revenue') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  // A shop that counts in lines sends one amount per line, and the day's
  // figure is their sum; the form has no total of its own to disagree with.
  const lines = await listRevenueLines(inShop.shop.id);
  const split = readCounterLines(lines, (field) => formData.get(field));
  if (!split.ok) return { fieldErrors: split.fieldErrors };

  const parsed = counterRevenueInput.safeParse({
    businessDate: formData.get('businessDate'),
    amountCents: lines.length > 0 ? centsToDecimal(split.totalCents) : formData.get('amount'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  // Recording only. A day already recorded is refused as a duplicate; changing
  // it is a correction (app/corrections), for administrators and the owner.
  try {
    await recordCounterRevenue(auth.principal, inShop.shop.id, parsed.data, split.amounts);
  } catch (error) {
    return explain(error);
  }

  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/');
  return { ok: true };
}

/** Records the day's till check (migration 0047). A day is checked once. */
export async function saveTillCheck(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record a till check') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = tillCheckInput.safeParse({
    businessDate: formData.get('businessDate'),
    floatCents: formData.get('float') ?? '',
    cashInCents: formData.get('cashIn'),
    cashOutCents: formData.get('cashOut') ?? '',
    countedCents: formData.get('counted'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await recordTillCheck(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/reports');
  return { ok: true };
}

/** Voids a till check recorded wrongly, so the till can be counted again. */
export async function voidTillCheckAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:void');
  if (!auth.ok) return { error: refusal(auth, 'revenue:void', 'void a till check') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = voidInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await voidTillCheck(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.reason,
    );
  } catch (error) {
    if (error instanceof CorrectionRefusedError) return { error: error.message };
    return explain(error);
  }
  revalidatePath(`/days/${String(formData.get('businessDate') ?? '')}`);
  revalidatePath('/reports');
  return { ok: true };
}

export async function saveExpense(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record expenses') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = expenseInput.safeParse({
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    categoryId: formData.get('categoryId'),
    // Only there when the category pays staff; see ExpenseCategoryFields.
    staffId: formData.get('staffId'),
    // There for any other category; see ExpenseCategoryFields.
    payeeId: formData.get('payeeId'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addExpense(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }

  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/expenses');
  revalidatePath('/');
  return { ok: true };
}

export async function saveBulkSale(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record sales') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = bulkSaleInput.safeParse({
    businessDate: formData.get('businessDate'),
    productId: formData.get('productId'),
    variantId: formData.get('variantId'),
    sizeId: formData.get('sizeId'),
    quantity: formData.get('quantity'),
    unitPriceCents: formData.get('unitPrice'),
    weight: formData.get('weight'),
    pricePerUnitCents: formData.get('pricePerUnit'),
    discount: formData.get('discount'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addBulkSale(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }

  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/');
  revalidatePath('/stock');
  return { ok: true };
}

/**
 * A charge sold on the day's page (migration 0051): a service, or an item
 * not kept in stock. It takes no stock, so it is taken with Products & stock
 * switched off.
 */
export async function saveChargeSale(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record sales') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = chargeSaleInput.safeParse({
    businessDate: formData.get('businessDate'),
    charge: formData.get('charge'),
    quantity: formData.get('quantity'),
    unitPriceCents: formData.get('unitPrice'),
    discount: formData.get('discount'),
    taxRateId: formData.get('taxRateId'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addChargeSale(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }

  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/');
  return { ok: true };
}

export async function closeAccountingPeriod(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('period:close');
  if (!auth.ok)
    return {
      error: 'Only an administrator or the owner can close a period, so nothing was saved.',
    };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = closePeriodInput.safeParse({
    periodStart: formData.get('periodStart'),
    periodEnd: formData.get('periodEnd'),
    note: formData.get('note') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await closePeriod(
      auth.principal,
      inShop.shop.id,
      parsed.data.periodStart,
      parsed.data.periodEnd,
      parsed.data.note,
    );
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg?.constraint === 'closed_periods_no_overlap') {
      return { error: 'That range overlaps a period that is already closed.' };
    }
    throw error;
  }

  revalidatePath('/periods');
  revalidatePath('/');
  return { ok: true };
}

export async function reopenAccountingPeriod(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('period:reopen');
  if (!auth.ok)
    return {
      error: 'Only an administrator or the owner can reopen a period, so nothing was saved.',
    };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const id = z.coerce.number().int().positive().safeParse(formData.get('id'));
  if (!id.success)
    return { error: 'That period was not found, so nothing was changed. Reload the page.' };

  try {
    await reopenPeriod(auth.principal, inShop.shop.id, id.data);
  } catch (error) {
    // reopenPeriod refuses a period that is already open or does not exist
    // (#31). Uncaught, that refusal was an error page — typically after
    // pressing Reopen twice, or in a second tab.
    if (error instanceof EntryInAnotherShopError) return { error: error.message };
    if (error instanceof ConcurrentEditError) {
      return { error: 'That period is already open, or no longer exists. Reload the page.' };
    }
    throw error;
  }
  revalidatePath('/periods');
  revalidatePath('/');
  return { ok: true };
}
