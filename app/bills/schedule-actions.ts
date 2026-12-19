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
  PeriodAlreadyAddedError,
  addAllDueBills,
  addScheduledBill,
  createBillSchedule,
  pauseBillSchedule,
  resumeBillSchedule,
  skipBillPeriod,
  updateBillSchedule,
  voidBillSkip,
} from '@/lib/revenue/bill-schedules';
import {
  billScheduleInput,
  scheduledBillInput,
  skipPeriodInput,
  voidSkipInput,
} from '@/lib/revenue/schemas';
import { businessToday } from '@/lib/reporting/today';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for repeating bills (migration 0033). Setting one up,
 * changing, pausing and resuming it are an administrator's or the owner's;
 * adding or skipping a period that has come due is anyone's who records
 * bills. Each authorizes for itself, and the database holds the same rules.
 */

const NOT_ADMIN = 'Only an administrator or the owner can set up or change repeating bills.';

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
    error instanceof PeriodAlreadyAddedError
  ) {
    return { error: error.message };
  }
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('repeating bill'),
    };
  }
  if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
  throw error;
}

/** A schedule or a period added moves the bills, expenses and reports. */
function revalidate(): void {
  revalidatePath('/', 'layout');
}

function scheduleFields(formData: FormData) {
  return {
    categoryId: formData.get('categoryId'),
    payeeId: formData.get('payeeId'),
    cycle: formData.get('cycle'),
    firstDate: formData.get('firstDate'),
    endsOn: formData.get('endsOn') ?? '',
    dueDays: formData.get('dueDays'),
    amountVaries: formData.get('amountVaries') ?? '',
    amountCents: formData.get('amount') ?? '',
    paidAutomatically: formData.get('paidAutomatically') ?? '',
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  };
}

/** Sets up a repeating bill in the shop the form was opened for. */
export async function saveBillSchedule(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('bills:schedule');
  if (!auth.ok) return { error: NOT_ADMIN };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = billScheduleInput.safeParse(scheduleFields(formData));
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await createBillSchedule(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

const versioned = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
});

/** Changes a repeating bill: bills added from then on follow it. */
export async function updateBillScheduleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('bills:schedule');
  if (!auth.ok) return { error: NOT_ADMIN };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const which = versioned.safeParse({ id: formData.get('id'), version: formData.get('version') });
  if (!which.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const parsed = billScheduleInput.safeParse(scheduleFields(formData));
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  const { idempotencyKey: _unused, ...input } = parsed.data;
  try {
    await updateBillSchedule(
      auth.principal,
      inShop.shop.id,
      which.data.id,
      which.data.version,
      input,
    );
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Pauses a repeating bill from today, or resumes it. */
export async function pauseBillScheduleAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('bills:schedule');
  if (!auth.ok) return { error: NOT_ADMIN };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const which = versioned.safeParse({ id: formData.get('id'), version: formData.get('version') });
  if (!which.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const today = await businessToday();
  try {
    if (formData.get('resume') === 'true') {
      await resumeBillSchedule(
        auth.principal,
        inShop.shop.id,
        which.data.id,
        which.data.version,
        today,
      );
    } else {
      await pauseBillSchedule(
        auth.principal,
        inShop.shop.id,
        which.data.id,
        which.data.version,
        today,
      );
    }
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Adds one period that has come due as a bill. */
export async function addScheduledBillAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record bills') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = scheduledBillInput.safeParse({
    scheduleId: formData.get('scheduleId'),
    periodDate: formData.get('periodDate'),
    dueDate: formData.get('dueDate'),
    amountCents: formData.get('amount'),
    reference: formData.get('reference') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await addScheduledBill(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Adds every period due whose amount is known. */
export async function addAllDueBillsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record bills') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const result = await addAllDueBills(auth.principal, inShop.shop.id, await businessToday());
  revalidate();
  if (result.refused.length === 0) return { ok: true };
  const added = result.added === 0 ? 'None were added.' : `${result.added} added; these were not.`;
  return {
    error: `${added} ${result.refused.map((each) => `${each.label}: ${each.message}`).join(' ')}`,
  };
}

/** Passes over a period that has come due, with why. */
export async function skipBillPeriodAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record bills') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = skipPeriodInput.safeParse({
    scheduleId: formData.get('scheduleId'),
    periodDate: formData.get('periodDate'),
    reason: formData.get('reason') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await skipBillPeriod(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/**
 * Takes back a skipped period (migration 0041), so it is listed as due
 * again. An administrator or the owner, with a reason, like any void.
 */
export async function voidBillSkipAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:void');
  if (!auth.ok) {
    return { error: 'Only an administrator or the owner can undo a skipped bill.' };
  }
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = voidSkipInput.safeParse({
    scheduleId: formData.get('scheduleId'),
    periodDate: formData.get('periodDate'),
    reason: formData.get('reason') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await voidBillSkip(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}
