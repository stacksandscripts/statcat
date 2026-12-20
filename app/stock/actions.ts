'use server';

import { featureRefusal } from '@/lib/features';
import { revalidatePath } from 'next/cache';
import type { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  type AddedProduct,
  addProduct,
  addProductSize,
  addProductType,
  addVariant,
  adjustStock,
  renameVariant,
  setVariantActive,
  transferStock,
  receiveStock,
  setCatalogRowActive,
  setProductActive,
  setProductCost,
  setProductPrices,
  setProductTypeTax,
} from '@/lib/revenue/products';
import {
  ConcurrentEditError,
  EntryInAnotherShopError,
  ClosedPeriodError,
  EntryNotFoundAfterRetryError,
  LedgerRefusalError,
  REOPEN_FIRST,
  editConflict,
} from '@/lib/revenue/errors';
import {
  productCostInput,
  productPricesInput,
  productInput,
  productSizeInput,
  productTypeInput,
  productVariantInput,
  renameVariantInput,
  stockAdjustmentInput,
  stockReceiptInput,
  stockTransferInput,
  stocktakeInput,
  countSalesInput,
} from '@/lib/revenue/schemas';
import { recordStocktake } from '@/lib/revenue/stocktakes';
import { recordSalesFromCount } from '@/lib/revenue/count-sales';
import { redirect } from 'next/navigation';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for the product catalog, its types and sizes, and its stock.
 * Each authorizes for itself rather than trusting the page.
 */

/** A product just added, or found already in the catalog, for the form to select. */
export interface ProductFormState extends FormState {
  readonly product?: AddedProduct;
}

function fieldErrorsFrom(error: z.ZodError): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    fieldErrors[key] ??= issue.message;
  }
  return { fieldErrors };
}

function explain(error: unknown): FormState {
  // A stock entry dated in a closed period (migration 0003).
  if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
  if (error instanceof LedgerRefusalError) return { error: error.message };
  if (error instanceof EntryInAnotherShopError) return { error: error.message };
  if (error instanceof EntryNotFoundAfterRetryError) return { error: error.message };
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('item'),
    };
  }
  throw error;
}

function revalidate(): void {
  revalidatePath('/stock');
  // The sale forms list products and their stock.
  revalidatePath('/days/[date]', 'page');
  revalidatePath('/deferred');
  revalidatePath('/invoices');
  revalidatePath('/reports');
  revalidatePath('/stock/count', 'layout');
}

/**
 * Adds a product, from Stock or from the middle of a sale. Anyone who records
 * sales may: a missing product must never stop one.
 */
export async function saveProduct(
  _prev: ProductFormState,
  formData: FormData,
): Promise<ProductFormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'add products') };
  const off = await featureRefusal('stock');
  if (off) return off;
  // Products are shared by both shops, but a form from a tab opened under the
  // other shop is still refused, as everywhere else.
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = productInput.safeParse({
    typeId: formData.get('typeId'),
    brandName: formData.get('brandName'),
    varietyName: formData.get('varietyName'),
    costCents: formData.get('cost') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const added = await addProduct(auth.principal, parsed.data);
    revalidate();
    return {
      ok: true,
      product: added,
    };
  } catch (error) {
    return explain(error);
  }
}

export async function saveProductCost(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('cost:read');
  if (!auth.ok) return { error: 'Only the owner can set what a product costs.' };
  const off = await featureRefusal('stock');
  if (off) return off;
  // Products are shared by both shops, but a form from a tab opened under the
  // other shop is still refused, as everywhere else.
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = productCostInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    costCents: formData.get('cost'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await setProductCost(auth.principal, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/**
 * A product's selling prices (migration 0027). The form lists each price it
 * shows under `priceKey` (a size's id, or "weight" for per unit of weight),
 * with `price-<key>` and the `version-<key>` it was opened at.
 */
export async function saveProductPrices(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('prices:edit');
  if (!auth.ok) return { error: 'Only an administrator or the owner sets selling prices.' };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const keys = formData.getAll('priceKey').map(String);
  const parsed = productPricesInput.safeParse({
    productId: formData.get('productId'),
    prices: keys.map((key) => {
      const version = String(formData.get(`version-${key}`) ?? '');
      return {
        sizeId: key === 'weight' ? null : Number(key),
        priceCents: String(formData.get(`price-${key}`) ?? ''),
        version: version === '' ? null : Number(version),
      };
    }),
  });
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ??
        'This page is out of date, so nothing was saved. Reload it and try again.',
    };
  }
  try {
    await setProductPrices(auth.principal, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function saveProductActive(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'retire products') };
  const off = await featureRefusal('stock');
  if (off) return off;
  // Products are shared by both shops, but a form from a tab opened under the
  // other shop is still refused, as everywhere else.
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const id = Number(formData.get('id'));
  const version = Number(formData.get('version'));
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(version)) {
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  }

  try {
    await setProductActive(auth.principal, id, version, formData.get('active') === 'true');
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function saveStockReceipt(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'receive stock') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = stockReceiptInput.safeParse({
    businessDate: formData.get('businessDate'),
    productId: formData.get('productId'),
    variantId: formData.get('variantId'),
    amount: formData.get('amount'),
    // Only on the owner's form.
    costCents: formData.get('cost') ?? '',
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await receiveStock(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Stock moved from this shop to another (migration 0010). */
export async function saveStockTransfer(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'move stock') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = stockTransferInput.safeParse({
    businessDate: formData.get('businessDate'),
    productId: formData.get('productId'),
    variantId: formData.get('variantId'),
    toShopId: formData.get('toShopId'),
    amount: formData.get('amount'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await transferStock(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

export async function saveStockAdjustment(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'adjust stock') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = stockAdjustmentInput.safeParse({
    businessDate: formData.get('businessDate'),
    productId: formData.get('productId'),
    variantId: formData.get('variantId'),
    amount: formData.get('amount'),
    reason: formData.get('reason'),
    notes: formData.get('notes') ?? '',
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await adjustStock(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/**
 * Adds a product type: what it is called, and whether it is sold by weight or
 * by count. Whoever keeps the other lists may (reference:edit).
 */
export async function saveProductType(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'add product types') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = productTypeInput.safeParse({
    name: formData.get('name'),
    unitKind: formData.get('unitKind'),
    // Absent for a type sold by count, whose form hides them.
    measureUnit: formData.get('measureUnit') ?? undefined,
    costUnit: formData.get('costUnit') ?? undefined,
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const added = await addProductType(auth.principal, parsed.data);
    if (!added.created) return { error: 'A product type with that name already exists.' };
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Adds a size a type is sold in, in the type's unit. */
export async function saveProductSize(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'add sizes') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = productSizeInput.safeParse({
    typeId: formData.get('typeId'),
    label: formData.get('label'),
    amount: formData.get('amount'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const added = await addProductSize(auth.principal, parsed.data);
    if (!added.created) return { error: 'This type already has a size with that label.' };
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/**
 * Adds a size or colour to a product (migration 0009). Its first is refused
 * while the product has stock not counted by variant.
 */
export async function saveVariant(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'add variants') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = productVariantInput.safeParse({
    productId: formData.get('productId'),
    label: formData.get('label'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const added = await addVariant(auth.principal, parsed.data);
    if (!added.created) return { error: 'This product already has a variant by that name.' };
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Renames a variant; sales already made keep the label they were made with. */
export async function saveVariantLabel(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'rename variants') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = renameVariantInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    label: formData.get('label'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await renameVariant(auth.principal, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Retires a variant from the forms, or brings it back. Nothing is deleted. */
export async function saveVariantActive(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'retire variants') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const id = Number(formData.get('id'));
  const version = Number(formData.get('version'));
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(version)) {
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  }

  try {
    await setVariantActive(auth.principal, id, version, formData.get('active') === 'true');
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/** Retires a product type or one of its sizes from the forms, or brings it back. */
export async function saveCatalogRowActive(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('reference:edit');
  if (!auth.ok) return { error: refusal(auth, 'reference:edit', 'retire product types or sizes') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const table = formData.get('table');
  const id = Number(formData.get('id'));
  const version = Number(formData.get('version'));
  if (
    (table !== 'product_types' && table !== 'product_sizes') ||
    !Number.isSafeInteger(id) ||
    !Number.isSafeInteger(version)
  ) {
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  }

  try {
    await setCatalogRowActive(
      auth.principal,
      table,
      id,
      version,
      formData.get('active') === 'true',
    );
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return { ok: true };
}

/**
 * Says what sales tax a sale of a product type charges off an invoice, from
 * now on (migration 0050). Owner only, like every tax choice.
 */
export async function saveProductTypeTax(
  _prev: FormState & { readonly notice?: string },
  formData: FormData,
): Promise<FormState & { readonly notice?: string }> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: refusal(auth, 'settings:edit', 'choose the sales tax on a type') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const id = Number(formData.get('id'));
  const version = Number(formData.get('version'));
  const raw = String(formData.get('taxRateId') ?? '');
  const taxRateId = raw === '' ? null : Number(raw);
  if (
    !Number.isSafeInteger(id) ||
    !Number.isSafeInteger(version) ||
    (taxRateId !== null && !(Number.isSafeInteger(taxRateId) && taxRateId > 0))
  ) {
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  }

  try {
    await setProductTypeTax(auth.principal, id, version, taxRateId);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  return {
    ok: true,
    notice:
      taxRateId === null
        ? 'Saved. Sales of this type carry no sales tax from now on.'
        : 'Saved. Sales of this type recorded from now on charge this tax.',
  };
}

/**
 * A stocktake (migration 0030): every product counted, in one go. The lines
 * come as JSON from the count page, which keeps a draft in the browser while
 * the shelf is being counted. The database works out each difference and
 * writes its adjustment; the page then shows what changed.
 */
export async function saveStocktake(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'count stock') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  let lines: unknown;
  try {
    lines = JSON.parse(String(formData.get('lines') ?? '[]'));
  } catch {
    return { error: 'The count could not be read. Reload the page and save it again.' };
  }
  const parsed = stocktakeInput.safeParse({
    businessDate: formData.get('businessDate'),
    notes: formData.get('notes') ?? '',
    lines,
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  let id: number;
  try {
    id = await recordStocktake(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  redirect(`/stock/count/${id}?saved=1`);
}

/**
 * Sales from a count (migration 0049): what is left of each product at the
 * end of the day. What is gone since the books, less what was given away or
 * damaged, is recorded as sold, with the count, in one go. The page then
 * shows what was recorded.
 */
export async function saveSalesFromCount(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record sales') };
  const off = await featureRefusal('stock');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  let lines: unknown;
  try {
    lines = JSON.parse(String(formData.get('lines') ?? '[]'));
  } catch {
    return { error: 'The count could not be read. Reload the page and save it again.' };
  }
  const parsed = countSalesInput.safeParse({
    businessDate: formData.get('businessDate'),
    notes: formData.get('notes') ?? '',
    lines,
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  let id: number;
  try {
    id = await recordSalesFromCount(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate();
  redirect(`/stock/count/${id}?saved=1`);
}
