'use server';

import { featureRefusal } from '@/lib/features';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { addCashLoan, addLoanRepayment, writeOffCashLoan } from '@/lib/revenue/mutations';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  EntryInAnotherShopError,
  LedgerRefusalError,
  REOPEN_FIRST,
  editConflict,
} from '@/lib/revenue/errors';
import { cashLoanInput, loanRepaymentInput, voidInput } from '@/lib/revenue/schemas';
import { businessToday } from '@/lib/reporting/today';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';

/**
 * Server actions for cash loans: lending, repayments and writing a loan off.
 *
 * Each asks for loans:manage itself, which only administrators and the owner
 * hold, rather than trusting the page that showed the form. The mutations ask
 * again.
 */

const REFUSED = 'Only an administrator or the owner can manage cash loans.';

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
  if (error instanceof LedgerRefusalError) return { error: error.message };
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('loan'),
    };
  }
  if (error instanceof ClosedPeriodError) {
    return { error: `${error.message} ${REOPEN_FIRST}` };
  }
  throw error;
}

/** The loans, and everywhere interest or a bad debt can show. */
function revalidate(businessDate?: string): void {
  revalidatePath('/loans');
  revalidatePath('/');
  revalidatePath('/reports');
  revalidatePath('/expenses');
  if (businessDate) revalidatePath(`/days/${businessDate}`);
}

export async function saveCashLoan(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('loans:manage');
  if (!auth.ok) return { error: REFUSED };
  const off = await featureRefusal('loans');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = cashLoanInput.safeParse({
    businessDate: formData.get('businessDate'),
    buyerId: formData.get('buyerId'),
    principalCents: formData.get('principal'),
    interestCents: formData.get('interest') ?? '',
    dueDate: formData.get('dueDate') ?? '',
    notes: formData.get('notes'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addCashLoan(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate(parsed.data.businessDate);
  return { ok: true };
}

export async function saveLoanRepayment(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('loans:manage');
  if (!auth.ok) return { error: REFUSED };
  const off = await featureRefusal('loans');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = loanRepaymentInput.safeParse({
    loanId: formData.get('loanId'),
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    notes: formData.get('notes'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addLoanRepayment(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate(parsed.data.businessDate);
  return { ok: true };
}

/**
 * Gives up on a loan. The principal never recovered is booked as a bad debt
 * on today's date, in the same transaction.
 */
export async function writeOffLoan(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('loans:manage');
  if (!auth.ok) return { error: REFUSED };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = voidInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  const today = await businessToday();
  try {
    await writeOffCashLoan(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.reason,
      today,
    );
  } catch (error) {
    return explain(error);
  }
  revalidate(today);
  return { ok: true };
}
