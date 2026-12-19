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
  editConflict,
} from '@/lib/revenue/errors';
import {
  SupplierPaymentError,
  addSupplierBill,
  payBill,
  paySupplier,
  voidSupplierBill,
} from '@/lib/revenue/bills';
import {
  billPaymentInput,
  supplierBillInput,
  supplierPaymentInput,
  voidInput,
} from '@/lib/revenue/schemas';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for supplier bills (migration 0032). Each authorizes for
 * itself; the database keeps payments within their bill.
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
  if (
    error instanceof EntryInAnotherShopError ||
    error instanceof LedgerRefusalError ||
    error instanceof CorrectionRefusedError ||
    error instanceof EntryNotFoundAfterRetryError ||
    error instanceof SupplierPaymentError
  ) {
    return { error: error.message };
  }
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('bill'),
    };
  }
  if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
  throw error;
}

/** A bill or its payment moves bills, expenses, days, reports and profit. */
function revalidate(): void {
  revalidatePath('/', 'layout');
}

export async function saveSupplierBill(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record bills') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = supplierBillInput.safeParse({
    businessDate: formData.get('businessDate'),
    dueDate: formData.get('dueDate'),
    categoryId: formData.get('categoryId'),
    payeeId: formData.get('payeeId'),
    reference: formData.get('reference') ?? '',
    amountCents: formData.get('amount'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addSupplierBill(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function payBillAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'pay bills') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = billPaymentInput.safeParse({
    billId: formData.get('billId'),
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await payBill(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function voidBillAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:void');
  if (!auth.ok) return { error: 'Only an administrator or the owner can void a bill.' };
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
    await voidSupplierBill(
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
  revalidate();
  return { ok: true };
}

/** Pays toward what a supplier is owed, oldest bill first. */
export async function paySupplierAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'pay bills') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = supplierPaymentInput.safeParse({
    payeeId: formData.get('payeeId'),
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await paySupplier(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}
