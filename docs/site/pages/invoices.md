An invoice groups several sale lines for one buyer under one number, with a
PDF to send. The **Invoices** page appears when Products & stock is on.

![The Invoices page: drafts, outstanding and overdue invoices](shots/invoices.png 'The Invoices page.')

## Cash or on credit

| Kind      | When it is paid | When it counts as revenue     |
| --------- | --------------- | ----------------------------- |
| Cash sale | Now             | The day of the invoice.       |
| On credit | Later           | The day each payment arrives. |

Invoices on credit need the Credit feature switched on. That is how the day's
page and Reports count revenue. Profit and loss counts a credit invoice on the
day it was sold (see [Reports and profit](reports.html#profit-and-loss)).

## Writing an invoice

1. Choose **New invoice** and select the buyer.
2. Choose cash or credit. For credit, set the payment terms: a number of days,
   a due date, or none agreed.
3. Add the buyer's reference if they gave one, such as a purchase order
   number. It is printed on the invoice.
4. **Add a line** for each product: size, quantity, price, and a discount if
   any.
5. **Add a charge** for anything that is not stock, such as delivery or a
   service. A charge is billed and counted like goods but takes no stock.
6. Choose the sales tax, and tick the lines it applies to.
7. **Issue it now**, or **Save as draft** to finish later.

## Drafts and issuing

A **draft** has no number, takes no stock, and can be changed freely.

**Issuing** an invoice gives it the next number, takes its lines from stock,
and locks it. An issued invoice keeps the seller's and buyer's details as they
were that day, so changing them in Settings later never alters an invoice
already sent.

![An issued invoice, with its lines, tax and payments](shots/invoice.png 'An issued invoice.')

## Numbers

Every invoice takes the next number in one series for the whole business. The
owner sets a prefix of up to twelve characters and the first number in
Settings. Numbers only go up: one already given is never given again, even if
its invoice is voided.

## Sales tax

The owner adds the rates the business charges in **Settings → Sales tax
rates**, and chooses which one a new invoice starts with.

- An invoice charges one rate, on the lines ticked as taxed.
- A buyer marked tax exempt is never charged tax.
- **Revenue never includes tax.** Tax is collected for the tax office, so
  reports show tax collected on its own line.
- Sales over the counter can carry tax too: see
  [Sales tax in a line's takings](shops.html#sales-tax-in-a-lines-takings).

## Sending and getting paid

Statcat does not send email. Download the PDF, send it yourself, then choose
**Mark as sent** to record the day it went.

For an invoice on credit, **Record a payment** on its page. A payment pays the
oldest lines first. The Invoices page shows what is outstanding and how many
days each invoice is past its due date.

## Returns and voiding

- Goods that come back are recorded as a [return](daily.html#returns) against
  the invoice line.
- An administrator or the owner can void an invoice, with a reason. One that
  has returns or payments has to have those put right first.

## Customer statements

On the Invoices page, **Customer statement** makes a PDF for one buyer over a
period: the opening balance, credit invoices, sales, payments and write-offs
with a running balance, and what is owed at the end by age.

## Who the business is on an invoice

**Settings → Invoice details** holds the business's name, address and other
details printed at the top of every invoice. Each buyer's "Bill to" details
are on the Lists page under Buyers.
