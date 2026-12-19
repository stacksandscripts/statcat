'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { featureRefusal } from '@/lib/features';
import {
  addInvoice,
  DraftNotReadyError,
  issueInvoice,
  markInvoiceSent,
  payInvoice,
  updateDraft,
  voidInvoice,
} from '@/lib/revenue/invoices';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  CorrectionRefusedError,
  EntryInAnotherShopError,
  LedgerRefusalError,
  REOPEN_FIRST,
  editConflict,
} from '@/lib/revenue/errors';
import {
  invoiceInput,
  invoicePaymentInput,
  issueInvoiceInput,
  markSentInput,
  MAX_INVOICE_LINES,
  voidInput,
} from '@/lib/revenue/schemas';
import type { FormState } from '@/app/days/actions';
import { shopForForm } from '@/lib/shops/current';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for invoices. Each authorizes for itself, checks the shop the
 * form was opened for, and answers a refusal with a sentence.
 */

export interface InvoiceFormState extends FormState {
  /** The invoice just recorded, to link to. */
  readonly invoice?: { readonly id: number; readonly number: string | null };
}

function fieldErrorsFrom(error: z.ZodError): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    fieldErrors[issue.path.join('.') || 'form'] ??= issue.message;
  }
  return {
    error: 'Check the highlighted fields.',
    fieldErrors,
  };
}

function explain(error: unknown): FormState {
  if (error instanceof EntryInAnotherShopError) return { error: error.message };
  if (error instanceof ConcurrentEditError) {
    return {
      error: editConflict('invoice'),
    };
  }
  if (error instanceof ClosedPeriodError) return { error: `${error.message} ${REOPEN_FIRST}` };
  if (error instanceof CorrectionRefusedError) return { error: error.message };
  if (error instanceof LedgerRefusalError) return { error: error.message };
  if (error instanceof DraftNotReadyError) {
    return { error: error.message, fieldErrors: error.fieldErrors };
  }
  throw error;
}

function revalidate(businessDate: string, id?: number): void {
  revalidatePath('/invoices');
  if (id) revalidatePath(`/invoices/${id}`);
  revalidatePath('/deferred');
  revalidatePath('/stock');
  revalidatePath('/');
  revalidatePath('/reports');
  if (businessDate) revalidatePath(`/days/${businessDate}`);
}

/** The form's form names for a line's fields, by what the schema calls them. */
const LINE_FIELDS = {
  charge: 'charge',
  productId: 'productId',
  variantId: 'variantId',
  sizeId: 'sizeId',
  quantity: 'quantity',
  unitPriceCents: 'unitPrice',
  weight: 'weight',
  pricePerUnitCents: 'pricePerUnit',
  discount: 'discount',
  taxable: 'taxable',
} as const;

/** The lines as the form sent them: `lines.0.productId`, `lines.1.productId`… */
function linesOf(formData: FormData): Record<string, FormDataEntryValue | null>[] {
  const lines: Record<string, FormDataEntryValue | null>[] = [];
  // One past the limit, so the schema can say there are too many.
  for (let index = 0; index <= MAX_INVOICE_LINES; index += 1) {
    // A line of goods sends its product; a charge (migration 0017), its label.
    if (!formData.has(`lines.${index}.productId`) && !formData.has(`lines.${index}.charge`)) break;
    lines.push(
      Object.fromEntries(
        Object.entries(LINE_FIELDS).map(([key, field]) => [
          key,
          formData.get(`lines.${index}.${field}`),
        ]),
      ),
    );
  }
  return lines;
}

/** The invoice's fields as its form sent them, for the schema. */
function invoiceFields(formData: FormData) {
  return {
    businessDate: formData.get('businessDate'),
    kind: formData.get('kind'),
    buyerId: formData.get('buyerId'),
    dueDate: formData.get('dueDate'),
    paymentTermsDays: formData.get('paymentTermsDays'),
    customerReference: formData.get('customerReference'),
    taxRateId: formData.get('taxRateId'),
    notes: formData.get('notes'),
    lines: linesOf(formData),
    idempotencyKey: formData.get('idempotencyKey'),
  };
}

/**
 * A new invoice, issued at once or saved as a draft: the form's two buttons
 * send intent "issue" or "draft".
 */
export async function saveInvoice(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record invoices') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = invoiceInput.safeParse(invoiceFields(formData));
  // A line's error comes back as lines.1.weight, which the form looks up.
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const off = await featureRefusal(parsed.data.kind === 'credit' ? 'credit' : 'stock');
  if (off) return off;

  try {
    const invoice = await addInvoice(auth.principal, inShop.shop.id, parsed.data, {
      draft: formData.get('intent') === 'draft',
    });
    revalidate(parsed.data.businessDate, invoice.id);
    return { ok: true, invoice };
  } catch (error) {
    return explain(error);
  }
}

/** A draft, changed: everything it holds, as the form now has it. */
export async function saveDraftInvoice(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'change invoices') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const opened = issueInvoiceInput
    .pick({ id: true, version: true })
    .safeParse({ id: formData.get('id'), version: formData.get('version') });
  if (!opened.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };

  const parsed = invoiceInput.safeParse(invoiceFields(formData));
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const off = await featureRefusal(parsed.data.kind === 'credit' ? 'credit' : 'stock');
  if (off) return off;

  try {
    await updateDraft(
      auth.principal,
      inShop.shop.id,
      opened.data.id,
      opened.data.version,
      parsed.data,
    );
  } catch (error) {
    return explain(error);
  }
  revalidate(parsed.data.businessDate, opened.data.id);
  return { ok: true, invoice: { id: opened.data.id, number: null } };
}

/** Issues a draft: it takes its number and its lines leave stock. */
export async function issueInvoiceAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'issue invoices') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const parsed = issueInvoiceInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    businessDate: formData.get('businessDate'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const invoice = await issueInvoice(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.businessDate,
    );
    revalidate(parsed.data.businessDate, invoice.id);
    return { ok: true, invoice };
  } catch (error) {
    return explain(error);
  }
}

/** Records the day an issued invoice went to its buyer. */
export async function markInvoiceSentAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'change invoices') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const parsed = markSentInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    sentOn: formData.get('sentOn'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await markInvoiceSent(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.sentOn,
    );
  } catch (error) {
    return explain(error);
  }
  revalidate('', parsed.data.id);
  return { ok: true };
}

export async function saveInvoicePayment(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:write');
  if (!auth.ok) return { error: refusal(auth, 'revenue:write', 'record payments') };
  const off = await featureRefusal('credit');
  if (off) return off;
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = invoicePaymentInput.safeParse({
    invoiceId: formData.get('invoiceId'),
    businessDate: formData.get('businessDate'),
    amountCents: formData.get('amount'),
    notes: formData.get('notes'),
    idempotencyKey: formData.get('idempotencyKey'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await payInvoice(auth.principal, inShop.shop.id, parsed.data);
  } catch (error) {
    return explain(error);
  }
  revalidate(parsed.data.businessDate, parsed.data.invoiceId);
  return { ok: true };
}

export async function voidInvoiceAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await assertSameOrigin();
  const auth = await authorize('revenue:correct');
  if (!auth.ok) return { error: refusal(auth, 'revenue:correct', 'void invoices') };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };

  const parsed = voidInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await voidInvoice(
      auth.principal,
      inShop.shop.id,
      parsed.data.id,
      parsed.data.version,
      parsed.data.reason,
    );
  } catch (error) {
    return explain(error);
  }
  revalidate(String(formData.get('businessDate') ?? ''), parsed.data.id);
  return { ok: true };
}
