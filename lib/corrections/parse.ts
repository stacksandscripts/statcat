import type { z } from 'zod';
import { readCounterLines } from '@/lib/revenue/line-amounts';
import { listRevenueLines } from '@/lib/revenue/lines';
import {
  correctBulkSaleInput,
  correctChargeSaleInput,
  correctCashLoanInput,
  correctCounterInput,
  correctDeferredPaymentInput,
  correctDeferredSaleInput,
  correctExpenseInput,
  correctLoanRepaymentInput,
  correctPackReceiptInput,
  correctStockMovementInput,
} from '@/lib/revenue/schemas';
import type { CorrectableEntry } from './entries';
import { centsToDecimal } from '@/lib/money';

/**
 * Reads a correction's values the way the correction form sends them, with
 * the rules of the entry's own kind.
 *
 * One reading for both who proposes and who saves: the correction action
 * saves what this returns, and an assistant's drafted correction is checked
 * with it when it is proposed (lib/claude/tools.ts), so a value the form
 * would refuse is refused there too, before a person ever opens the draft.
 */

type Read = (name: string) => FormDataEntryValue | null | undefined;

export type ParsedCorrection =
  | {
      readonly kind: 'counter';
      readonly data: z.infer<typeof correctCounterInput>;
      readonly amounts: Extract<ReturnType<typeof readCounterLines>, { ok: true }>['amounts'];
    }
  | { readonly kind: 'expense'; readonly data: z.infer<typeof correctExpenseInput> }
  | { readonly kind: 'bulk-sale'; readonly data: z.infer<typeof correctBulkSaleInput> }
  | { readonly kind: 'charge-sale'; readonly data: z.infer<typeof correctChargeSaleInput> }
  | { readonly kind: 'credit-sale'; readonly data: z.infer<typeof correctDeferredSaleInput> }
  | { readonly kind: 'credit-payment'; readonly data: z.infer<typeof correctDeferredPaymentInput> }
  | { readonly kind: 'cash-loan'; readonly data: z.infer<typeof correctCashLoanInput> }
  | { readonly kind: 'loan-repayment'; readonly data: z.infer<typeof correctLoanRepaymentInput> }
  | { readonly kind: 'stock'; readonly data: z.infer<typeof correctStockMovementInput> }
  | { readonly kind: 'pack'; readonly data: z.infer<typeof correctPackReceiptInput> };

export type CorrectionReading =
  | { readonly ok: true; readonly parsed: ParsedCorrection }
  | { readonly ok: false; readonly fieldErrors: Record<string, string> };

function refused(error: z.ZodError): CorrectionReading {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    fieldErrors[key] ??= issue.message;
  }
  return { ok: false, fieldErrors };
}

/**
 * The correction `read` describes for `entry`, or the fields it gets wrong.
 * `version` is the one the entry was shown at, checked again when it saves.
 */
export async function parseCorrection(
  entry: CorrectableEntry,
  shopId: number,
  version: unknown,
  read: Read,
): Promise<CorrectionReading> {
  const date = entry.businessDate;
  switch (entry.kind) {
    case 'counter': {
      const lines = await listRevenueLines(shopId, { from: date, to: date });
      const split = readCounterLines(lines, (field) => read(field) ?? null);
      if (!split.ok) return { ok: false, fieldErrors: split.fieldErrors };
      const parsed = correctCounterInput.safeParse({
        id: entry.id,
        version,
        amountCents: lines.length > 0 ? centsToDecimal(split.totalCents) : read('amount'),
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'counter', data: parsed.data, amounts: split.amounts } };
    }
    case 'expense': {
      const parsed = correctExpenseInput.safeParse({
        id: entry.id,
        version,
        amountCents: read('amount'),
        categoryId: read('categoryId'),
        // Only on the owner's form; anyone else's has no such field.
        staffId: read('staffId'),
        // Who any other expense paid (migration 0033), on everyone's form.
        payeeId: read('payeeId'),
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'expense', data: parsed.data } };
    }
    case 'bulk-sale': {
      if (entry.charge) {
        // A charge sold off an invoice (migration 0051).
        const charge = correctChargeSaleInput.safeParse({
          id: entry.id,
          version,
          quantity: read('quantity'),
          unitPriceCents: read('unitPrice'),
          discount: read('discount'),
        });
        if (!charge.success) return refused(charge.error);
        return { ok: true, parsed: { kind: 'charge-sale', data: charge.data } };
      }
      const parsed = correctBulkSaleInput.safeParse({
        id: entry.id,
        version,
        productId: read('productId'),
        variantId: read('variantId'),
        sizeId: read('sizeId'),
        quantity: read('quantity'),
        unitPriceCents: read('unitPrice'),
        weight: read('weight'),
        pricePerUnitCents: read('pricePerUnit'),
        discount: read('discount'),
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'bulk-sale', data: parsed.data } };
    }
    case 'credit-sale': {
      const parsed = correctDeferredSaleInput.safeParse({
        id: entry.id,
        version,
        businessDate: date,
        buyerId: read('buyerId'),
        productId: read('productId'),
        variantId: read('variantId'),
        sizeId: read('sizeId'),
        quantity: read('quantity'),
        unitPriceCents: read('unitPrice'),
        weight: read('weight'),
        pricePerUnitCents: read('pricePerUnit'),
        discount: read('discount'),
        dueDate: read('dueDate') ?? '',
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'credit-sale', data: parsed.data } };
    }
    case 'credit-payment': {
      const parsed = correctDeferredPaymentInput.safeParse({
        id: entry.id,
        version,
        amountCents: read('amount'),
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'credit-payment', data: parsed.data } };
    }
    case 'cash-loan': {
      const parsed = correctCashLoanInput.safeParse({
        id: entry.id,
        version,
        businessDate: date,
        buyerId: read('buyerId'),
        principalCents: read('principal'),
        interestCents: read('interest') ?? '',
        dueDate: read('dueDate') ?? '',
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'cash-loan', data: parsed.data } };
    }
    case 'loan-repayment': {
      const parsed = correctLoanRepaymentInput.safeParse({
        id: entry.id,
        version,
        amountCents: read('amount'),
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'loan-repayment', data: parsed.data } };
    }
    case 'stock': {
      const parsed = correctStockMovementInput.safeParse({
        id: entry.id,
        version,
        amount: read('amount'),
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'stock', data: parsed.data } };
    }
    case 'pack': {
      const parsed = correctPackReceiptInput.safeParse({
        id: entry.id,
        version,
        productId: read('productId'),
        sizeId: read('sizeId'),
        expectedQuantity: read('expectedQuantity'),
        actualQuantity: read('actualQuantity'),
        notes: read('notes') ?? '',
      });
      if (!parsed.success) return refused(parsed.error);
      return { ok: true, parsed: { kind: 'pack', data: parsed.data } };
    }
  }
}
