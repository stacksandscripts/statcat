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
import { addSaleReturn, voidSaleReturn } from '@/lib/revenue/returns';
import { saleReturnInput, voidInput } from '@/lib/revenue/schemas';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for returns (migration 0029). Each authorizes for itself;
 * the database works out the refund and refuses what cannot come back.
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
    error instanceof EntryNotFoundAfterRetryError
  ) {
    return { error: error.message };
  }
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('return'),
    };
  }
  if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
  throw error;
}

/**
 * A return moves a day, stock, the credit ledger, invoices, statements and
 * reports, so everything is read afresh.
 */
function revalidate(): void {
  revalidatePath('/', 'layout');
}

export async function saveSaleReturn(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record returns') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = saleReturnInput.safeParse({
    saleKind: formData.get('saleKind'),
    saleId: formData.get('saleId'),
    businessDate: formData.get('businessDate'),
    quantity: formData.get('quantity'),
    refundMethod: formData.get('refundMethod') ?? 'cash',
    restock: formData.get('restock') === 'on',
    reason: formData.get('reason'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addSaleReturn(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function voidSaleReturnAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:void');
  if (!auth.ok) return { error: 'Only an administrator or the owner can void a return.' };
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
    await voidSaleReturn(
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
