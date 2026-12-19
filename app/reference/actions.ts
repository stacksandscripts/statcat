'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  MergeIntoSelfError,
  ProductMergeConflictError,
  NameTakenError,
  NotOrderableError,
  createReferenceRow,
  mergeReferenceRows,
  moveReferenceRow,
  renameReferenceRow,
  retireReferenceRow,
  type MoveDirection,
  type ReferenceKind,
} from '@/lib/revenue/reference-data';
import { ConcurrentEditError, LEDGER_MESSAGES, editConflict } from '@/lib/revenue/errors';
import { addBuyer, saveBuyerDetails } from '@/lib/revenue/buyers';
import { buyerDetailsInput, hasControlCharacter, NO_CONTROL_MESSAGE } from '@/lib/revenue/schemas';
import { LIST_NAME_MAX } from '@/lib/text-limits';
import { PayeeCategoryError, addPayee, setPayeeCategories } from '@/lib/revenue/payees';
import { CategoryPayFixedError, setCategoryPaysStaff } from '@/lib/revenue/pay-categories';
import { setCategoryBuysStock, setCategoryOutsideProfit } from '@/lib/revenue/stock-categories';
import { alreadyListed } from '@/lib/revenue/reference-messages';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Looking after the lists everything else points at.
 *
 * Renaming and retiring ask for reference:edit, which every member holds:
 * neither rewrites the books, because *_source_text records what each row was
 * called when it was written. Merging asks for reference:merge, because it
 * repoints rows that may sit inside closed periods — and enforce_closed_period
 * would refuse a member regardless of what this interface offered.
 */

export interface ReferenceFormState {
  readonly error?: string;
  readonly notice?: string;
  readonly fieldErrors?: Record<string, string>;
}

/** A name on one of the lists, as the Lists page takes it. */
const listName = z
  .string({ error: 'Enter a name.' })
  .trim()
  .min(1, 'Enter a name.')
  .max(LIST_NAME_MAX, `Names must be ${LIST_NAME_MAX} characters or fewer.`)
  .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE);

const kind = z.enum(['buyer', 'brand', 'variety', 'category', 'staff', 'payee']);

const renameInput = z.object({
  kind,
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  name: listName,
});

const retireInput = z.object({
  kind,
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  active: z.enum(['true', 'false']),
});

const mergeInput = z.object({
  kind,
  sourceId: z.coerce.number().int().positive(),
  sourceVersion: z.coerce.number().int().positive(),
  targetId: z.coerce.number().int().positive(),
});

const createInput = z.object({
  kind,
  name: listName,
});

/** The categories ticked on a payee's form: each checkbox submits one id. */
const categoryIds = z.array(z.coerce.number().int().positive());

const payeeCategoriesInput = z.object({
  id: z.coerce.number().int().positive(),
  categoryIds,
});

const reorderInput = z.object({
  kind,
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  direction: z.enum(['up', 'down']),
});

function fieldErrorsFrom(error: z.ZodError): ReferenceFormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    fieldErrors[issue.path.join('.') || 'form'] ??= issue.message;
  }
  return { fieldErrors };
}

function explain(error: unknown): ReferenceFormState {
  if (error instanceof NameTakenError) return { error: error.message };
  if (error instanceof MergeIntoSelfError) return { error: error.message };
  if (error instanceof ProductMergeConflictError) return { error: error.message };
  if (error instanceof NotOrderableError) return { error: error.message };
  if (error instanceof PayeeCategoryError) return { error: error.message };
  if (error instanceof CategoryPayFixedError) return { error: error.message };
  // Expenses other than salary name a payee, which salary never does
  // (migration 0033), so a category whose expenses name payees cannot be
  // merged into Salary.
  if ((error as { code?: string }).code === 'SC018') {
    return {
      error:
        'These expenses name who they were paid to, and salary names staff instead, so they cannot be merged into a category that pays staff.',
    };
  }
  // A salary expense names who it paid, and only a category that pays staff
  // may (migration 0032), so Salary cannot be merged into one that does not.
  if ((error as { code?: string }).code === 'SC015') {
    return {
      error:
        'Salary expenses name the person paid, so they can only be merged into a category that pays staff.',
    };
  }
  // A shared name is used in shops this person does not work at (migration
  // 0018), so merging it would change entries there.
  if ((error as { code?: string }).code === 'SC050') {
    return {
      error:
        'This name is used in shops you do not work at, so merging it would change their entries. Ask the owner, or someone who works at every shop, to merge it.',
    };
  }
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('list entry'),
    };
  }
  throw error;
}

/** Every page that renders one of these lists. */
function refresh(): void {
  revalidatePath('/reference');
  revalidatePath('/deferred');
  revalidatePath('/expenses');
  revalidatePath('/deliveries');
  revalidatePath('/');
}

export async function renameAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'rename list entries') };

  const parsed = renameInput.safeParse({
    kind: formData.get('kind'),
    id: formData.get('id'),
    version: formData.get('version'),
    name: formData.get('name'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  // The buyer list is per shop, so a form opened on one shop's list must not
  // change another's. The shared lists are checked the same way, for one rule.
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    await renameReferenceRow(
      auth.principal,
      parsed.data.kind as ReferenceKind,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.name,
      parsed.data.version,
    );
    refresh();
    return { notice: 'Renamed.' };
  } catch (error) {
    return explain(error);
  }
}

export async function retireAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok)
    return { error: refusal(auth, 'reference:edit', 'retire or reactivate list entries') };

  const parsed = retireInput.safeParse({
    kind: formData.get('kind'),
    id: formData.get('id'),
    version: formData.get('version'),
    active: formData.get('active'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    const active = parsed.data.active === 'true';
    await retireReferenceRow(
      auth.principal,
      parsed.data.kind as ReferenceKind,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      active,
    );
    refresh();
    // Retiring changes what new entries can choose. It never touches history.
    return { notice: active ? 'Back on the list.' : 'Retired from new entries.' };
  } catch (error) {
    return explain(error);
  }
}

export async function mergeAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:merge');
  if (!auth.ok) {
    return {
      error:
        'Merging can change entries in closed periods, so only an administrator or the owner can merge. Nothing was saved.',
    };
  }

  const parsed = mergeInput.safeParse({
    kind: formData.get('kind'),
    sourceId: formData.get('sourceId'),
    sourceVersion: formData.get('sourceVersion'),
    targetId: formData.get('targetId'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    const result = await mergeReferenceRows(
      auth.principal,
      parsed.data.kind as ReferenceKind,
      inShop.shop.id,
      parsed.data.sourceId,
      parsed.data.targetId,
      parsed.data.sourceVersion,
    );
    refresh();
    return {
      notice:
        result.total === 0
          ? 'Merged. Nothing pointed at it.'
          : `Merged, moving ${result.total} row${result.total === 1 ? '' : 's'}.`,
    };
  } catch (error) {
    return explain(error);
  }
}

const categoryPayInput = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  paysStaff: z.enum(['true', 'false']),
});

/**
 * Says whether a category pays staff (migration 0022).
 *
 * The owner's: an expense in such a category names the person paid, which
 * only the owner sees afterwards. The database refuses anyone else (SC055),
 * and any change once the category has expenses (SC056).
 */
export async function categoryPayAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('pay:read');
  if (!auth.ok) return { error: 'Only the owner says which categories pay staff.' };

  const parsed = categoryPayInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    paysStaff: formData.get('paysStaff'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    const paysStaff = parsed.data.paysStaff === 'true';
    await setCategoryPaysStaff(auth.principal, parsed.data.id, parsed.data.version, paysStaff);
    refresh();
    return {
      notice: paysStaff
        ? 'Expenses in this category now name the person paid.'
        : 'Expenses in this category now name a payee.',
    };
  } catch (error) {
    return explain(error);
  }
}

const categoryStockInput = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  buysStock: z.enum(['true', 'false']),
});

/**
 * Says whether a category buys stock to sell (migration 0031), so profit and
 * loss counts its expenses in the cost of goods sold.
 *
 * The owner's, as profit and loss is: the database refuses anyone else, and
 * a category that pays staff or that the app files into itself (SC069).
 */
export async function categoryStockAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('cost:read');
  if (!auth.ok) return { error: 'Only the owner says which categories buy stock.' };

  const parsed = categoryStockInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    buysStock: formData.get('buysStock'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    const buysStock = parsed.data.buysStock === 'true';
    await setCategoryBuysStock(auth.principal, parsed.data.id, parsed.data.version, buysStock);
    refresh();
    revalidatePath('/profit');
    return {
      notice: buysStock
        ? 'Profit and loss now counts these expenses as stock bought.'
        : 'Profit and loss now counts these expenses as running costs.',
    };
  } catch (error) {
    if ((error as { code?: string }).code === 'SC069') {
      return { error: LEDGER_MESSAGES.category_stock };
    }
    return explain(error);
  }
}

const categoryOutsideProfitInput = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  outsideProfit: z.enum(['true', 'false']),
});

/**
 * Says whether a category's expenses are money out that is not a cost of the
 * business, such as what the owner draws (migration 0042), so profit and loss
 * lists them under the result instead of taking them off it.
 *
 * The owner's, as profit and loss is: the database refuses anyone else, and
 * a category that buys stock, pays staff or that the app files into itself
 * (SC085).
 */
export async function categoryOutsideProfitAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('cost:read');
  if (!auth.ok) {
    return { error: 'Only the owner says which categories are not a cost of the business.' };
  }

  const parsed = categoryOutsideProfitInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    outsideProfit: formData.get('outsideProfit'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    const outsideProfit = parsed.data.outsideProfit === 'true';
    await setCategoryOutsideProfit(
      auth.principal,
      parsed.data.id,
      parsed.data.version,
      outsideProfit,
    );
    refresh();
    revalidatePath('/profit');
    return {
      notice: outsideProfit
        ? 'Profit and loss now leaves these expenses out of the costs.'
        : 'Profit and loss now counts these expenses as running costs.',
    };
  } catch (error) {
    if ((error as { code?: string }).code === 'SC085') {
      return { error: LEDGER_MESSAGES.category_outside_profit };
    }
    return explain(error);
  }
}

/**
 * Changes where a category sits in the list.
 *
 * Only the expense categories have an order to change: they are chosen from a
 * short select, and the order they appear in is the order someone reaches for
 * them. Until now that order was whatever the seed established, and nothing
 * could alter it.
 *
 * Asks for reference:edit, like renaming. It moves no rows between periods and
 * changes no figure — the same category means the same thing wherever it sits.
 */
export async function reorderAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'reorder this list') };

  const parsed = reorderInput.safeParse({
    kind: formData.get('kind'),
    id: formData.get('id'),
    version: formData.get('version'),
    direction: formData.get('direction'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    const moved = await moveReferenceRow(
      auth.principal,
      parsed.data.kind as ReferenceKind,
      parsed.data.id,
      parsed.data.version,
      parsed.data.direction as MoveDirection,
    );
    refresh();
    return moved
      ? { notice: 'Moved.' }
      : // Said rather than silently ignored: a button that does nothing and
        // reports success teaches people to distrust the ones that work.
        { notice: 'Already at the end of the list.' };
  } catch (error) {
    return explain(error);
  }
}

/**
 * Adds a row to a list.
 *
 * Buyers go through addBuyer, which is idempotent on the normalized key and
 * already used by the credit screen. The others are inserted here; expense
 * categories are the case the plan actually asked for, since adding one had
 * been a migration or hand-written SQL.
 */
export async function createAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'add to this list') };

  const parsed = createInput.safeParse({ kind: formData.get('kind'), name: formData.get('name') });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const { kind: which, name } = parsed.data;
  try {
    if (which === 'buyer') {
      const added = await addBuyer(auth.principal, inShop.shop.id, name);
      refresh();
      return added.created
        ? { notice: 'Added.' }
        : { error: alreadyListed(name, added.mergedInto) };
    }

    if (which === 'payee') {
      const ids = categoryIds.safeParse(formData.getAll('categoryId'));
      if (!ids.success) return { error: 'Choose the categories this payee is paid under.' };
      const added = await addPayee(auth.principal, inShop.shop.id, name, ids.data);
      refresh();
      return added.created
        ? { notice: 'Added.' }
        : { error: alreadyListed(name, added.mergedInto) };
    }

    const added = await createReferenceRow(
      auth.principal,
      which as ReferenceKind,
      inShop.shop.id,
      name,
    );
    refresh();
    return added.created ? { notice: 'Added.' } : { error: alreadyListed(name, added.mergedInto) };
  } catch (error) {
    return explain(error);
  }
}

/**
 * Which categories a payee is paid under. Asks for reference:edit, as adding
 * a payee does: it changes what a form offers, not what the books say.
 */
export async function payeeCategoriesAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok)
    return {
      error: refusal(auth, 'reference:edit', 'change which categories a payee is paid under'),
    };

  const parsed = payeeCategoriesInput.safeParse({
    id: formData.get('id'),
    categoryIds: formData.getAll('categoryId'),
  });
  if (!parsed.success) return { error: 'Choose the categories this payee is paid under.' };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  try {
    await setPayeeCategories(auth.principal, parsed.data.id, parsed.data.categoryIds);
    refresh();
    return { notice: 'Saved.' };
  } catch (error) {
    return explain(error);
  }
}

/**
 * A buyer's billing details: what an invoice to them prints under "Bill to",
 * and the days they are given to pay. Invoices already issued keep the
 * details they were issued with; the next one prints these.
 */
export async function saveBuyerDetailsAction(
  _prev: ReferenceFormState,
  formData: FormData,
): Promise<ReferenceFormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'change buyers') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = buyerDetailsInput.safeParse(
    Object.fromEntries(
      [
        'id',
        'version',
        'contactName',
        'billingAddress',
        'email',
        'phone',
        'taxNumber',
        'paymentTermsDays',
        'taxExemptNumber',
      ].map((key) => [key, formData.get(key) ?? '']),
    ),
  );
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      fieldErrors[issue.path.join('.') || 'form'] ??= issue.message;
    }
    return { error: 'Check the highlighted fields.', fieldErrors };
  }

  try {
    await saveBuyerDetails(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    if (error instanceof ConcurrentEditError) {
      return {
        error: editConflict('buyer'),
      };
    }
    throw error;
  }
  refresh();
  revalidatePath('/invoices');
  return { notice: 'Billing details saved. Invoices issued from now on print them.' };
}
