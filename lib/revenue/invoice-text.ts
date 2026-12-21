import { formatCents, type MoneyFormat } from '@/lib/money';
import { amountText, goodsLabel, unitSymbol, type UnitFormat } from '@/lib/products';
import type { AgeBucket, InvoiceKind, InvoiceLine, InvoiceStatus } from './invoices';
import { AGE_BAND_LABELS } from './aging';

/**
 * How an invoice and its lines are put into words, the same on the page and
 * on the PDF. Kept apart from the queries so a client component can use it.
 */

/** The longest label a charge (migration 0017) may have, as the database allows. */
export const MAX_CHARGE_LABEL = 80;

/** "Cash sale" or "On credit". */
export function invoiceKindText(kind: InvoiceKind): string {
  return kind === 'cash' ? 'Cash sale' : 'On credit';
}

/** An invoice's terms: "Cash sale", "Due on receipt", "Net 30", or "On credit" with none agreed. */
export function invoiceTermsText(kind: InvoiceKind, paymentTermsDays: number | null): string {
  if (kind === 'cash') return invoiceKindText(kind);
  if (paymentTermsDays === null) return invoiceKindText(kind);
  return paymentTermsDays === 0 ? 'Due on receipt' : `Net ${paymentTermsDays}`;
}

/** Where an invoice stands, in a word or two. */
export function invoiceStatusText(status: InvoiceStatus): string {
  return {
    draft: 'Draft',
    unsent: 'Not sent',
    sent: 'Sent',
    part_paid: 'Part paid',
    overdue: 'Overdue',
    paid: 'Paid',
    written_off: 'Written off',
    void: 'Void',
  }[status];
}

/** How late an amount owed is, by its age bucket. */
export const AGE_BUCKET_TEXT: Record<AgeBucket, string> = {
  current: AGE_BAND_LABELS[0],
  '1-30': AGE_BAND_LABELS[1],
  '31-60': AGE_BAND_LABELS[2],
  '61-90': AGE_BAND_LABELS[3],
  '90+': AGE_BAND_LABELS[4],
};

/** A percent as people write it: 8.875 is "8.875%", 20 is "20%". */
export function percentText(percent: number): string {
  return `${Number(percent.toFixed(3))}%`;
}

/** The tax line of an invoice: "State sales tax (8.875%)", or "Sales tax" before it is issued. */
export function invoiceTaxLabel(invoice: {
  readonly taxName: string | null;
  readonly taxPercent: number | null;
}): string {
  return invoice.taxName && invoice.taxPercent !== null
    ? `${invoice.taxName} (${percentText(invoice.taxPercent)})`
    : 'Sales tax';
}

/** An invoice's number, or "Draft" while it has none. */
export function invoiceLabel(invoice: { readonly number: string | null }): string {
  return invoice.number ?? 'Draft';
}

/** What a line is of: "2 × QP Brand · Name (Type)", or "1.37 kg of Brand · Name (Type)". */
export function invoiceLineGoods(line: InvoiceLine, format: UnitFormat & MoneyFormat): string {
  if (line.chargeLabel) return line.chargeLabel;
  const goods = line.priceUnit
    ? `${amountText(line.sizeAmount, line, format)} of ${goodsLabel(line)}`
    : `${line.sizeLabel} ${goodsLabel(line)}`;
  const discount = invoiceLineDiscount(line, format);
  return discount ? `${goods}, ${discount}` : goods;
}

/**
 * A line's discount in words (migration 0027): "less 10% (£2.50)" or
 * "less £2.50", or null for none. The amount is already off the line's total.
 */
export function invoiceLineDiscount(
  line: Pick<InvoiceLine, 'discountCents' | 'discountPercent'>,
  format: MoneyFormat,
): string | null {
  const cents = line.discountCents ?? 0;
  if (cents <= 0) return null;
  const amount = formatCents(cents, format);
  return line.discountPercent ? `less ${line.discountPercent}% (${amount})` : `less ${amount}`;
}

/** How many: the count of a sized line, or the weight of a weighed one. */
export function invoiceLineQuantity(line: InvoiceLine, format: UnitFormat): string {
  return line.priceUnit ? amountText(line.sizeAmount, line, format) : String(line.quantity);
}

/** The price a line was sold at: "$15.00", or "$8.99 per kg". */
export function invoiceLinePrice(
  line: InvoiceLine,
  format: MoneyFormat,
  money: (cents: number) => string = (cents) => formatCents(cents, format),
): string {
  return line.priceUnit && line.pricePerUnitCents !== null
    ? `${money(line.pricePerUnitCents)} per ${unitSymbol(line.priceUnit)}`
    : money(line.unitPriceCents);
}
