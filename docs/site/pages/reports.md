Reports are read from the same entries everyone records, for the shop you are
signed in to. Nothing has to be prepared or closed first.

![The Reports page: totals, a revenue chart and the period breakdown](shots/reports.png 'The Reports page.')

## Choosing dates

Reports, Expenses, Deliveries and Pay share one date picker: a single button
showing the range in words and dates, with arrows either side to step earlier
or later. Open it for quick ranges, such as the last 30 days or last month, or for
exact From and To dates.

## The Reports page

- **Totals** for the range: revenue, expenses, product sales, credit
  collected and other income (loan interest, and money in recorded as other
  income, such as rent received).
- **Revenue by period**, as a chart and as a table holding the same figures.
  Group by day, week, month, quarter or year. Weeks run Monday to Sunday.
- **Operating metrics:** the average, median, best and weakest counter day,
  and expenses as a share of revenue.
- **Expenses by category** and **product sales by product**.
- **Sales tax collected**, shown apart from revenue: the tax on invoices, on
  product sales, and in counter takings, by rate. Use it for the tax return.
- **Held for others**, if a counter line's takings are
  [held for others](shops.html#tips-and-money-held-for-others), such as tips:
  what each held line took. It is not revenue.
- **Till checks**, if the till was [checked](daily.html#till-check) on any day
  in the range: what it should have held, what was counted, and the net amount
  over or short.
- **Stock counted up or down**, by reason.

### What counts as revenue, and when

| Money                     | Counted as revenue                                    |
| ------------------------- | ----------------------------------------------------- |
| Counter revenue           | On its day, less any sales tax in the takings.        |
| Takings held for others   | Never. They are listed under Held for others.         |
| Product sales for cash    | On the day of the sale, before tax, less refunds.     |
| Services and charges      | As product sales: on the day, before tax.             |
| Credit sales and invoices | On the day each payment arrives, not the day of sale. |
| Loan repayments           | Never. Only interest received counts.                 |
| Other income              | On its day, with loan interest received.              |
| Other money in            | Never: capital, borrowing, refunds and the rest.      |
| Sales tax                 | Never. It is shown on its own line.                   |

## Exports

- **Download PDF** makes a report that leads with a one-page summary,
  compared with the same number of days before. Long ranges are grouped more
  coarsely so the report stays a few pages; **Include every day** adds each
  day as an appendix. The business's logo and name are at the top.
- **Export CSV** downloads the figures for a spreadsheet. The file starts
  with where it came from and when, writes money as plain decimals so a
  spreadsheet reads them as numbers, and escapes anything a spreadsheet would
  treat as a formula.

### For your accountant

Administrators and the owner also see **For your accountant** on the Reports
page: a button for each kind of entry, which downloads every entry of that
kind in the chosen range as a CSV file, one row per entry.

| File            | One row per                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------- |
| Counter revenue | Day's counter takings, the sales tax in them, what was held for others, and the revenue left. |
| Till checks     | Day the till was checked, with what it should have held and the difference.                   |
| Product sales   | Line sold for cash, with its discount, total and tax.                                         |
| Returns         | Return, with its refund and whether the goods went back in stock.                             |
| Credit sales    | Line sold on credit, with what has been paid and returned to date.                            |
| Credit payments | Payment received, split into revenue and tax.                                                 |
| Supplier bills  | Bill, with what has been paid and what is still owed.                                         |
| Other money in  | Entry of money in that is not a sale, with its kind. Only other income is revenue.            |
| Cash loans      | Loan given, with what has been repaid.                                                        |
| Loan repayments | Repayment, with how much of it was interest.                                                  |
| Stock entries   | Stock received, adjusted, sent to or received from another shop, or returned.                 |
| Expenses        | Expense, with its category and who it paid.                                                   |

Files for a feature that is switched off in Settings are not offered. Voided
entries are left out, and a corrected entry shows its corrected figures. What
a product cost appears only in the owner's files. Every download is recorded
with who took it and when.

## Profit and loss

**Profit and loss** is the owner's page. It works out, for a range of dates:

![Profit and loss: revenue, cost of goods sold, gross and net profit](shots/profit.png 'Profit and loss, seen by the owner.')

- **Revenue.** Counter sales, product sales and other income as on the
  Reports page, and **credit sales on the day they were sold**, less what
  came back, whether or not the buyer has paid yet.
- **Cost of goods sold:** stock at the start, plus what was spent buying
  stock, plus stock moved in from other shops, less stock moved out to
  them, less stock at the end. Moving stock between shops is never counted
  as goods sold.
- **Gross profit**, then **running costs** by category, then **net profit**.

For this to work, the owner marks which expense categories buy stock, on the
category's page under Lists. Stock is valued at what each
product cost on the day: when a product's cost changes, stock from that day on
is valued at the new cost, and earlier periods keep the figures they had.
Sales tax is left out.

Profit and loss counts what was earned and owed, not only what was paid:

- A **credit sale** counts on the day it was sold. Payments on it later are
  in no figure here. If it is written off, what was still owed is a running
  cost on that day, **Credit sales written off**.
- A **supplier bill** counts on the day it is dated, paid or not: as stock
  bought if its category buys stock, otherwise as a running cost. Paying the
  bill later is in no figure here.
- Everything else counts on the day the money came in or went out.

This is so the goods a shop sold and what it took for them, and the stock it
received and what it owes for it, land in the same period. The Reports page
is different on purpose: it shows money in and out on the day it moved. So
profit for a month can differ from the month's net on the Reports page.

Some money that goes out is not a cost of the business: what the owner draws
for themselves, tax paid over, a loan repaid, equipment bought. Record it as
an expense under its own category, then open that category under Lists and
choose **Not a business cost**. Those expenses still show as money out on the
day and in Reports. Profit and loss no longer takes them off the profit, and
lists them under net profit as **Paid out, not a business cost**. Changing
the mark moves no money; it changes where past expenses of that category are
shown, in every period.

Some money that comes in is not revenue either: what the owner puts in, money
borrowed, a supplier's refund. It is recorded on the **Other money in** page
(see [Expenses and bills](bills.html#other-money-in)) and is not counted as
revenue. The one kind there that is revenue is **Other income**, such as rent
received or a commission: it is a line of revenue, with loan interest. A **supplier's refund** is taken off the cost of the category it was
spent under, so the profit rises by it; the category's line says how much was
refunded. The other kinds are in no figure, and are listed under net profit as
**Paid in, not revenue**.

The page has its own PDF, and **Export CSV** downloads
the same statement line by line for a spreadsheet.

With more than one shop, the page has a switch between the shop you are signed
in to and **All shops**. All shops shows the same statement with a column for
each shop and a **Total** for the business. Stock moved between shops is moved
out of one and into another at the same cost, so it adds nothing to the
business's cost of goods. The all-shops statement exports as CSV; the PDF is
one shop's.

## Search

**Search** finds entries by the words in their notes: counter revenue,
expenses, credit sales, credit payments and delivery checks in the shop you
are in. Other notes, such as those on bills, stock entries and other money in,
are not searched. Put a phrase in quotes for an exact match, and narrow by
dates or entry type with the filters.

![Search results for a word in the notes, across expenses and delivery checks](shots/search.png 'Searching the notes.')

## Bank balances

If the owner has connected a bank, the **Bank** page shows what each account
holds. It is separate from the books: no report reads from it. See
[Settings and administration](settings.html#bank-balances).
