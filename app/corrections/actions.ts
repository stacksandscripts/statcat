'use server';

import { getFeatures } from '@/lib/features';
import { getBusinessSettings } from '@/lib/settings/business';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { can, type Principal } from '@/lib/auth/authorize';
import { closeDraft, DraftError, openDraftFor, type DraftKind } from '@/lib/claude/drafts';
import { loadCorrectable, type CorrectableEntry } from '@/lib/corrections/entries';
import { describeChanges } from '@/lib/corrections/fields';
import { entryHome, isEntryKind, KIND_TABLE } from '@/lib/corrections/kinds';
import { parseCorrection } from '@/lib/corrections/parse';
import {
  correctCashLoan,
  correctLoanRepayment,
  correctCounterRevenue,
  correctDeferredPayment,
  correctDeferredSale,
  correctExpense,
  correctPackReceipt,
  correctStockMovement,
  correctBulkSale,
  correctChargeSale,
  voidRow,
} from '@/lib/revenue/mutations';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  CorrectionRefusedError,
  EntryInAnotherShopError,
  LedgerRefusalError,
  REOPEN_FIRST,
  editConflict,
} from '@/lib/revenue/errors';
import { changeReason } from '@/lib/revenue/schemas';
import { shopForForm } from '@/lib/shops/current';

/**
 * Correcting and voiding recorded entries, for administrators and the owner.
 *
 * Both are reached only from an entry's own page, after a review step that
 * shows what will change. Each asks for its capability here rather than
 * trusting the page, reloads the entry from this shop rather than trusting the
 * form, and requires a reason, which the audit trail keeps with the change.
 */

export interface CorrectionState {
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
}

function explain(error: unknown): CorrectionState {
  if (error instanceof CorrectionRefusedError) return { error: error.message };
  if (error instanceof EntryInAnotherShopError) return { error: error.message };
  if (error instanceof LedgerRefusalError) return { error: error.message };
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('entry'),
    };
  }
  if (error instanceof ClosedPeriodError) {
    return { error: `${error.message} ${REOPEN_FIRST}` };
  }
  throw error;
}

/**
 * The open draft this form was filled from, if any (lib/claude/drafts.ts),
 * read before the save so a draft closed meanwhile is left alone.
 */
async function draftFor(
  formData: FormData,
  entry: CorrectableEntry,
  shopId: number,
  kind: DraftKind,
) {
  if (!formData.get('draft')) return null;
  return openDraftFor(formData.get('draft'), {
    shopId,
    kind,
    entryKind: entry.kind,
    entryId: entry.id,
  });
}

/** The correction is saved; its draft, if it had one, is confirmed by the same person. */
async function confirmDraft(principal: Principal, draft: { id: number } | null): Promise<void> {
  if (!draft) return;
  try {
    await closeDraft(principal, draft.id, 'confirmed');
  } catch (error) {
    // Someone discarded it in the meantime: the correction stands regardless.
    if (!(error instanceof DraftError)) throw error;
  }
  revalidatePath('/ai');
}

function revalidate(entry: CorrectableEntry): void {
  revalidatePath(entryHome(entry.kind, entry.businessDate));
  // Any sale or stock entry changes what is on hand.
  revalidatePath('/stock');
  revalidatePath(`/days/${entry.businessDate}`);
  revalidatePath('/corrections');
  revalidatePath('/reports');
  revalidatePath('/');
}

/** The entry the form names, reloaded from the shop the session is in. */
async function entryFor(
  formData: FormData,
  shopId: number,
  principal: Principal,
): Promise<{ ok: true; entry: CorrectableEntry; shopId: number } | { ok: false; error: string }> {
  const kind = formData.get('kind');
  const id = Number(formData.get('id'));
  if (!isEntryKind(kind) || !Number.isSafeInteger(id) || id <= 0) {
    return { ok: false, error: 'That entry could not be found. Nothing was saved.' };
  }
  const entry = await loadCorrectable(shopId, kind, id, { seesPay: can(principal, 'pay:read') });
  if (!entry) return { ok: false, error: 'That entry could not be found. Nothing was saved.' };
  if (entry.closedBecause) return { ok: false, error: entry.closedBecause };
  return { ok: true, entry, shopId };
}

/**
 * Back to where the entry lives (its day, Credit or Delivery checks), which says what
 * was done and links to the log. Corrections are usually made while going
 * through a day, and landing on the log left the admin to find their way back.
 */
async function arrival(entry: CorrectableEntry, done: 'corrected' | 'voided'): Promise<string> {
  const home = entryHome(entry.kind, entry.businessDate, await getFeatures());
  return `${home}?done=${done}&entry=${entry.kind}`;
}

export async function correctEntryAction(
  _prev: CorrectionState,
  formData: FormData,
): Promise<CorrectionState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:correct');
  if (!auth.ok) return { error: 'Only an administrator or the owner can correct an entry.' };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const found = await entryFor(formData, inShop.shop.id, auth.principal);
  if (!found.ok) return { error: found.error };
  const { entry, shopId } = found;

  const reason = changeReason.safeParse(formData.get('reason') ?? '');
  if (!reason.success) return { fieldErrors: { reason: reason.error.issues[0]!.message } };

  // The same comparison the review step showed, so a correction that changes
  // nothing is refused here too.
  const read = (name: string) => String(formData.get(name) ?? '');
  if (describeChanges(entry.fields, read, await getBusinessSettings()).length === 0) {
    return { error: 'Nothing has changed, so there is nothing to correct.' };
  }

  // The version the page was opened at, so a change made since is refused.
  const version = formData.get('version');
  const date = entry.businessDate;
  const draft = await draftFor(formData, entry, shopId, 'correct');

  // Read with the rules of the entry's own kind (lib/corrections/parse.ts),
  // the same reading a drafted correction is checked with when proposed.
  const reading = await parseCorrection(entry, shopId, version, (name) => formData.get(name));
  if (!reading.ok) return { fieldErrors: reading.fieldErrors };
  const { parsed } = reading;

  try {
    switch (parsed.kind) {
      case 'counter':
        await correctCounterRevenue(
          auth.principal,
          shopId,
          parsed.data.id,
          parsed.data.version,
          parsed.data.amountCents,
          parsed.data.notes,
          date,
          parsed.amounts,
          reason.data,
        );
        break;
      case 'expense':
        await correctExpense(auth.principal, shopId, parsed.data, date, reason.data);
        break;
      case 'bulk-sale':
        await correctBulkSale(auth.principal, shopId, parsed.data, date, reason.data);
        break;
      case 'charge-sale':
        await correctChargeSale(auth.principal, shopId, parsed.data, date, reason.data);
        break;
      case 'credit-sale':
        await correctDeferredSale(auth.principal, shopId, parsed.data, reason.data);
        break;
      case 'credit-payment':
        await correctDeferredPayment(auth.principal, shopId, parsed.data, date, reason.data);
        break;
      case 'cash-loan':
        await correctCashLoan(auth.principal, shopId, parsed.data, reason.data);
        break;
      case 'loan-repayment':
        await correctLoanRepayment(auth.principal, shopId, parsed.data, date, reason.data);
        break;
      case 'stock':
        await correctStockMovement(auth.principal, shopId, parsed.data, date, reason.data);
        break;
      case 'pack':
        await correctPackReceipt(auth.principal, shopId, parsed.data, date, reason.data);
        break;
    }
  } catch (error) {
    return explain(error);
  }

  await confirmDraft(auth.principal, draft);
  revalidate(entry);
  redirect(await arrival(entry, 'corrected'));
}

export async function voidEntryAction(
  _prev: CorrectionState,
  formData: FormData,
): Promise<CorrectionState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:void');
  if (!auth.ok) return { error: 'Only an administrator or the owner can void an entry.' };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const found = await entryFor(formData, inShop.shop.id, auth.principal);
  if (!found.ok) return { error: found.error };
  const { entry, shopId } = found;

  const reason = changeReason.safeParse(formData.get('reason') ?? '');
  if (!reason.success) return { fieldErrors: { reason: reason.error.issues[0]!.message } };
  const version = Number(formData.get('version'));
  if (!Number.isSafeInteger(version))
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const draft = await draftFor(formData, entry, shopId, 'void');

  try {
    await voidRow(
      auth.principal,
      shopId,
      KIND_TABLE[entry.kind],
      entry.id,
      version,
      reason.data,
      entry.businessDate,
    );
  } catch (error) {
    return explain(error);
  }

  await confirmDraft(auth.principal, draft);
  revalidate(entry);
  redirect(await arrival(entry, 'voided'));
}
