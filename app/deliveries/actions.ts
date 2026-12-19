'use server';

import { featureRefusal } from '@/lib/features';
import { revalidatePath } from 'next/cache';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { addPackReceipt } from '@/lib/revenue/mutations';

import { packReceiptInput } from '@/lib/revenue/schemas';
import { ClosedPeriodError, LedgerRefusalError, REOPEN_FIRST } from '@/lib/revenue/errors';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

export async function savePackReceipt(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record delivery checks') };
  const off = await featureRefusal('packs');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = packReceiptInput.safeParse({
    businessDate: formData.get('businessDate'),
    productId: formData.get('productId'),
    sizeId: formData.get('sizeId'),
    expectedQuantity: formData.get('expectedQuantity'),
    actualQuantity: formData.get('actualQuantity'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.') || 'form';
      fieldErrors[key] ??= issue.message;
    }
    return { fieldErrors };
  }

  try {
    await addPackReceipt(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    if (error instanceof ClosedPeriodError) {
      return { error: `${error.message} ${REOPEN_FIRST}` };
    }
    if (error instanceof LedgerRefusalError) return { error: error.message };
    throw error;
  }

  revalidatePath('/deliveries');
  revalidatePath('/');
  return { ok: true };
}
