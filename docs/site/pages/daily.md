The books are kept one day at a time. Each day in each shop has its own page
holding that day's counter revenue, product sales, returns, expenses and
credit payments.

![A day's page, with revenue, product sales and expenses](shots/day.png "One day's page.")

## Finding a day

- **Record today** in the menu opens today's page for your shop.
- The **Yesterday** card at the top of the menu shows what the shop took
  yesterday against the same day the week before, and whether that day's till
  was checked. Select the figure to open yesterday's page, or the till line to
  go straight to its till check.
- A number beside **Bills**, **Invoices** or **AI access** in the menu counts
  what is waiting: bills late or due within a week, invoices overdue, and
  drafts from an assistant waiting to be confirmed. There is no number when
  nothing waits.
- **Days** lists every day with its revenue and expenses. Select a day to open
  it.

"Today" follows the business's timezone, set in Settings, not the clock of the
device you are holding. A business open past midnight can also say when its
day ends ([Settings](settings.html#a-day-that-ends-after-midnight)): at 6:00
am, a sale entered at 4am still goes on the night before.

## Counter revenue

Counter revenue is the day's takings over the counter, typed as one figure
when the day is counted.

1. Open the day and go to **Counter revenue**.
2. Type the counted total. If the shop has
   [counter lines](shops.html#counter-lines), type each line's figure and the
   day's total is their sum. Type what was taken, tax included: where the
   owner has said a line's takings have
   [sales tax in them](shops.html#sales-tax-in-a-lines-takings), the form says
   so under the field, and the day shows its revenue after the tax. A line
   [held for others](shops.html#tips-and-money-held-for-others), such as tips,
   says so too: it is counted with the day but is not revenue.
3. Add a note if something about the day is worth remembering, then save.

Each day holds one counter revenue entry per shop. Once it is recorded, the
page shows it with a **Correct or void** link for administrators and the
owner; members cannot change it.

## Till check

A till check compares the cash in the till with what should be there. It is
optional, and takes four figures:

| Figure            | What to type                                                   |
| ----------------- | -------------------------------------------------------------- |
| Cash at the start | What was in the till before the day's trade. Blank is nothing. |
| Cash taken        | Cash from sales and payments. Leave out card and transfers.    |
| Cash paid out     | Expenses, refunds or anything else paid from the till.         |
| Cash counted      | What is in the till now.                                       |

1. Open the day and choose **Check the till**.
2. Type the figures. The form starts with what the till was last counted
   with, and shows what should be in the till (start, plus taken, less paid
   out) and whether the count is **over**, **short** or **balanced** before
   you save.
3. Add a note if you know why it is off, then save.

The till check measures the till. It changes no revenue, expense or profit
figure. A day is checked once. If a figure was wrong, an administrator or the
owner voids the check with a reason, and the till is checked again. The
Reports page lists the checks in its range and adds up what was over or
short.

## Product sales

If Products & stock is switched on, sales of particular products are recorded
on the day's page with **Record sale**.

- Choose the product, its size (and variant, if it has them), and the
  quantity. The form starts with the product's saved selling price, which you
  can change for this sale.
- A product sold by weight can be sold by its actual weight at a price per
  unit, and one sold by volume by the amount poured (1.5 fl oz at a price per
  fl oz). The form shows the rounded total before you save.
- A line can take a **discount**, as an amount or a percent.
- If the product's type [charges a sales tax](stock.html#sales-tax-on-a-product-type),
  the sale carries it: added on top of the price, or taken out of it when your
  prices include tax (Settings → Sales tax). The line shows its total before
  tax, with the tax beside it. The tax is not revenue.
- The quantity sold comes out of that shop's stock. A sale that would take
  stock below zero is refused.
- A shop that does not write sales down as it goes can use **From a count**
  instead: count what is left at the end of the day, and the rest is recorded
  as sold. See [Sales from a count](stock.html#sales-from-a-count).

![A day's product sales, with the tax on two of them and two services sold](shots/day-sales.png 'Product sales on a day, seen by an administrator.')

Several products for one buyer, or a sale that needs a document, is better
recorded as an [invoice](invoices.html).

## Sales without stock

A service, such as a haircut or a repair, or an item the shop does not keep
in stock, is recorded on the day's page with **Other sale** (or **Record
sale** when Products & stock is switched off, where the section is just
**Sales**).

- Say what was sold, how many, and the price of one. What you have sold
  before is offered as you type, so the same service keeps the same name.
- A line can take a **discount**, as an amount or a percent.
- If the business charges sales tax, choose the tax the sale carries, or
  none. It is added on top of the price, or taken out of it when your prices
  include tax (Settings → Sales tax). The tax is not revenue.
- Nothing comes out of stock, and it counts in the day's sales.
- **Correct or void** changes how many, the price and the discount. What was
  sold and its tax stay as recorded: void the sale and record it again to
  change them.

## Returns

Goods brought back are recorded with **Return** beside the original sale
line, dated the day they came back, with a reason.

- Return some or all of a line. More than was sold is refused.
- Statcat works out the refund from what the line was sold for, after its
  discount and with its tax.
- Tick restock if the goods go back on the shelf, and they return to stock.
- A charge line, such as delivery or a fee, offers **Refund** instead:
  nothing comes back to the shelf, only the money.
- A cash refund comes off that day's product sales. On a credit sale, the
  return can come off what the buyer owes instead. If the return is more
  than is still owed, the rest is paid back, up to what the buyer has paid.

## Expenses

The **Expenses** section of the day's page records money going out that day: the
amount, its category, who was paid, and a note.

- Staff pay names the person paid. Every other category names a payee from
  the Lists page.
- Money owed to a supplier but not yet paid is a **bill**, not an expense.
  See [Expenses and bills](bills.html).

## Credit payments

If Credit is switched on, payments received from credit buyers on that day are
listed on the day's page. They are recorded on the
[Credit](credit-and-loans.html) page.

## Good to know

- **Dates up to seven days ahead.** An entry can be dated at most seven days
  after today, so a mistyped year is refused instead of being filed where no
  report shows it. An entry cannot be dated before 1 January 2000 either; the
  owner can move that back for older records.
- **No double entries.** If you tap Save twice, or the connection drops and
  the form is sent again, the second attempt finds the entry the first one
  made.
- **Your typing is kept.** If a save is refused, the form keeps what you
  typed and says what to fix.
- **Closed periods.** A day inside a closed period cannot take new entries.
  See [Corrections and closed periods](corrections.html).
- **On a phone.** Every page works at phone width. A table becomes a list:
  each row shows its name and amount, and tapping it opens the details and the
  buttons to correct or void it. A row marked with an arrow to the right opens
  its own page. Where a section has more than one way to add something, the
  arrow beside its main button lists the others.

![A day's page on a phone](shots/day-phone.png 'A sale tapped open on a phone.')
