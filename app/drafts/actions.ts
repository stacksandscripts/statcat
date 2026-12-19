'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  closeDraft,
  confirmExpenseDraft,
  DRAFT_CAPABILITY,
  draftPath,
  DraftError,
  getDraft,
  openDraftFor,
} from '@/lib/claude/drafts';
import {
  ClosedPeriodError,
  EntryInAnotherShopError,
  LedgerRefusalError,
  REOPEN_FIRST,
} from '@/lib/revenue/errors';
import { expenseInput } from '@/lib/revenue/schemas';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Confirming or discarding a draft an assistant proposed (lib/claude/drafts.ts).
 *
 * A drafted expense is saved here exactly as the expense form saves one: the
 * same capability, the same shop check, the same schema and mutation, as the
 * person signed in, in the same transaction that marks the draft confirmed.
 * The draft's own key makes a second press save nothing new. Corrections and voids are confirmed on the correction page itself
 * (app/corrections/actions.ts), which marks their draft.
 */

export interface DraftFormState {
  readonly error?: string;
}

const GONE = 'This draft is no longer waiting: someone confirmed or discarded it, or it expired.';

export async function confirmExpenseDraftAction(
  _prev: DraftFormState,
  formData: FormData,
): Promise<DraftFormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record expenses') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const draft = await openDraftFor(formData.get('draft'), {
    shopId: inShop.shop.id,
    kind: 'expense',
  });
  if (!draft) return { error: GONE };

  const proposal = draft.proposal as Record<string, unknown>;
  const parsed = expenseInput.safeParse({
    businessDate: proposal.businessDate,
    amountCents:
      typeof proposal.amountCents === 'number' ? (proposal.amountCents / 100).toFixed(2) : '',
    categoryId: proposal.categoryId,
    payeeId: proposal.payeeId ?? '',
    notes: proposal.notes ?? '',
    idempotencyKey: draft.idempotencyKey,
  });
  if (!parsed.success) {
    return { error: `${parsed.error.issues[0]!.message} Discard the draft and ask again.` };
  }

  try {
    await confirmExpenseDraft(auth.principal, inShop.shop.id, draft.id, parsed.data);
  } catch (error) {
    if (error instanceof DraftError) return { error: error.message };
    if (error instanceof EntryInAnotherShopError) return { error: error.message };
    if (error instanceof LedgerRefusalError) return { error: error.message };
    if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
    throw error;
  }

  revalidatePath(`/days/${parsed.data.businessDate}`);
  revalidatePath('/expenses');
  revalidatePath('/ai');
  revalidatePath('/');
  redirect(draftPath(draft.id));
}

export async function discardDraftAction(
  _prev: DraftFormState,
  formData: FormData,
): Promise<DraftFormState> {
  await assertSameOrigin();
  const id = Number(formData.get('draft'));
  const found = Number.isSafeInteger(id) && id > 0 ? await getDraft(id) : null;
  if (!found) return { error: GONE };
  const auth = await authorize(DRAFT_CAPABILITY[found.kind]);
  if (!auth.ok) return { error: refusal(auth, DRAFT_CAPABILITY[found.kind], 'discard this draft') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  if (found.shopId !== inShop.shop.id) return { error: GONE };
  const note = String(formData.get('note') ?? '').slice(0, 300);
  try {
    await closeDraft(auth.principal, found.id, 'discarded', note);
  } catch (error) {
    if (error instanceof DraftError) return { error: error.message };
    throw error;
  }
  revalidatePath('/ai');
  redirect(draftPath(found.id));
}
