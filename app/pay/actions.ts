'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  DuplicateDateError,
  EntryInAnotherShopError,
  LedgerRefusalError,
  REOPEN_FIRST,
  editConflict,
} from '@/lib/revenue/errors';
import { addExpense } from '@/lib/revenue/mutations';
import { payInput } from '@/lib/revenue/schemas';
import { parseMoneyToCents } from '@/lib/money';
import { getPayPerson, PAY_CYCLES, PayProfileError, savePayProfile } from '@/lib/revenue/pay';
import { PAY_BASES } from '@/lib/revenue/pay-terms';
import { isValidDate } from '@/lib/reporting/range';
import { shopForForm } from '@/lib/shops/current';

/**
 * A person's pay profile, set on the Pay page: what they are usually paid,
 * the shops they work in and their account.
 *
 * The owner's (pay:manage); the database refuses anyone else (SC057). The
 * profile describes what is expected and changes no expense.
 */

export interface PayFormState {
  readonly error?: string;
  readonly notice?: string;
  readonly fieldErrors?: Record<string, string>;
}

const ids = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
});

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export async function savePayProfileAction(
  _prev: PayFormState,
  formData: FormData,
): Promise<PayFormState> {
  await assertSameOrigin();
  const auth = await authorize('pay:manage');
  if (!auth.ok) return { error: 'Only the owner sets what a person is paid.' };

  const parsed = ids.safeParse({ id: formData.get('id'), version: formData.get('version') });
  if (!parsed.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const fieldErrors: Record<string, string> = {};

  // An amount is never guessed: anything that is not plainly one is refused.
  const amount = text(formData, 'pay');
  let payCents: number | null = null;
  if (amount !== '') {
    const money = parseMoneyToCents(amount);
    if (!money.ok || money.cents <= 0) {
      fieldErrors.pay = 'Enter an amount above zero, such as 450.00, or leave it empty.';
    } else {
      payCents = money.cents;
    }
  }

  const cycleText = text(formData, 'cycle');
  const payCycle = PAY_CYCLES.find((cycle) => cycle === cycleText) ?? null;
  if (cycleText !== '' && payCycle === null) fieldErrors.cycle = 'Choose a cycle from the list.';

  const basisText = text(formData, 'basis');
  const payBasis = PAY_BASES.find((basis) => basis === basisText) ?? null;
  if (payBasis === null) fieldErrors.basis = 'Choose how their pay is worked out.';

  const day = (name: string, label: string): string | null => {
    const value = text(formData, name);
    if (value === '') return null;
    if (!isValidDate(value)) {
      fieldErrors[name] = `Enter the ${label} as a date, or leave it empty.`;
      return null;
    }
    return value;
  };
  const startedOn = day('startedOn', 'first day');
  const endedOn = day('endedOn', 'last day');
  if (startedOn && endedOn && endedOn < startedOn) {
    fieldErrors.endedOn = 'The last day cannot be before the first.';
  }

  // A ticked box sends "on"; each ticked shop sends its id.
  const allShops = text(formData, 'allShops') === 'on';
  const shopIds = z.array(z.coerce.number().int().positive()).safeParse(formData.getAll('shops'));
  if (!shopIds.success) fieldErrors.shops = 'Choose shops from the list.';
  else if (!allShops && shopIds.data.length === 0) {
    fieldErrors.shops = 'Choose at least one shop this person works in.';
  }

  const account = text(formData, 'userId');
  const userId = z.uuid().safeParse(account);
  if (account !== '' && !userId.success) fieldErrors.userId = 'Choose an account from the list.';

  if (Object.keys(fieldErrors).length > 0) return { fieldErrors };

  try {
    await savePayProfile(auth.principal, parsed.data.id, parsed.data.version, {
      payCents,
      payCycle,
      payBasis: payBasis ?? 'fixed',
      startedOn,
      endedOn,
      allShops,
      shopIds: shopIds.success ? shopIds.data : [],
      userId: userId.success ? userId.data : null,
    });
  } catch (error) {
    if (error instanceof PayProfileError) return { error: error.message };
    if (error instanceof ConcurrentEditError) {
      return { error: editConflict('person') };
    }
    throw error;
  }
  revalidatePath('/pay');
  revalidatePath(`/pay/${parsed.data.id}`);
  revalidatePath('/reference');
  revalidatePath('/expenses');
  return { notice: 'Saved.' };
}

export interface RecordPayState {
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
  readonly ok?: boolean;
}

/**
 * Pay recorded from a person's Pay page: an expense in a category that pays
 * staff, in the shop the form was opened for, with what kind of pay it was
 * and the days it was for (migration 0024).
 *
 * It is the same ledger entry the expense forms make, so everything that
 * guards an expense guards it: a closed period, a shop the person does not
 * work in (SC058), a category that does not pay staff.
 */
export async function recordPayAction(
  _prev: RecordPayState,
  formData: FormData,
): Promise<RecordPayState> {
  await assertSameOrigin();
  const auth = await authorize('pay:manage');
  if (!auth.ok) return { error: 'Only the owner records pay here.' };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = payInput.safeParse({
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    categoryId: formData.get('categoryId'),
    staffId: formData.get('staffId'),
    payKind: formData.get('payKind'),
    payPeriodStart: formData.get('payPeriodStart') ?? '',
    payPeriodEnd: formData.get('payPeriodEnd') ?? '',
    advanceSettledCents: formData.get('advanceSettled') ?? '',
    payUnits: formData.get('payUnits') ?? '',
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      fieldErrors[issue.path.join('.') || 'form'] ??= issue.message;
    }
    return { fieldErrors };
  }

  // Days or hours are kept with the person's rate as it stands now, so the
  // entry still reads right after the rate changes.
  const { payUnits, ...entry } = parsed.data;
  let rate: { payUnits: number; payUnit: 'day' | 'hour'; payRateCents: number } | null = null;
  if (payUnits !== null && entry.payKind === 'regular') {
    const person = await getPayPerson(entry.staffId);
    const basis = person?.payBasis ?? 'fixed';
    if (!person || basis === 'fixed' || person.payCents === null) {
      return {
        fieldErrors: {
          payUnits: 'This person is not paid by the day or hour. Set a rate on their pay profile.',
        },
      };
    }
    rate = { payUnits, payUnit: basis, payRateCents: person.payCents };
  }

  try {
    await addExpense(auth.principal, inShop.shop.id, { ...entry, ...rate });
  } catch (error) {
    if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
    if (
      error instanceof EntryInAnotherShopError ||
      error instanceof DuplicateDateError ||
      error instanceof LedgerRefusalError
    ) {
      return { error: error.message };
    }
    throw error;
  }

  revalidatePath('/pay');
  revalidatePath(`/pay/${parsed.data.staffId}`);
  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/expenses');
  revalidatePath('/');
  return { ok: true };
}
