Money going out is recorded in two ways. An **expense** is money that has
left. A **bill** is money that is owed and has not left yet.

## Expenses

Record an expense on the day's page or on the **Expenses** page with **Record
expense**: the date, the amount, the category, who was paid, and a note.

![The Expenses page: total spend, where it goes and the expense ledger](shots/expenses.png 'The Expenses page.')

- **Categories** are the business's own, set up at first run and kept on the
  Lists page. They are shared by every shop.
- **Payees** are who the money went to. A payee is tagged with the categories
  it is paid under, so the form offers only the payees that fit.
- **Staff pay** names a person from the Staff list instead of a payee. See
  [Staff pay](pay.html).

The Expenses page shows total spend for a range of dates, spend over time,
where it goes by category and by payee, and every entry. **Export CSV**
downloads the entries.

## Other money in

Some money that comes in is not a sale. An administrator or the owner records it on
the **Other money in** page, under Admin in the menu, with **Record money in**: the date, the amount,
the kind, and a note.

![The Other money in page: totals by kind and each entry](shots/money-in.png 'The Other money in page.')

| Kind                   | For                                                                 | In profit and loss                     |
| ---------------------- | ------------------------------------------------------------------- | -------------------------------------- |
| Put in by the owner    | The owner's own money paid into the business.                       | Listed under net profit, in no figure. |
| Borrowed               | A loan the business received. Repaying it is an expense.            | Listed under net profit, in no figure. |
| Refund from a supplier | Money a supplier gave back. Names the supplier and category.        | Taken off that category's cost.        |
| Other income           | Earned, though not from a sale: rent received, a fee, a commission. | Revenue, as **Other income**.          |
| Other money in         | Anything else that is not a sale or income. Say what in the note.   | Listed under net profit, in no figure. |

Only **Other income** is revenue. It counts on the day's page, in Reports and
in profit and loss as **Other income**, together with any interest earned on
cash loans. Use it for money the business earned without selling anything,
such as rent from a flat or a chair it lets, a booking fee or a commission.
None of the other kinds is revenue: recording the owner's money or a loan as
revenue would overstate what the business took. A
repayment of a loan the business received is an expense: give it a category
marked **Not a business cost** so it does not count against the profit (see
[Reports and profit](reports.html#profit-and-loss)).

An entry cannot be changed once recorded. One entered by mistake is voided
with a reason: it stays on the list, struck through, and stops counting.
Record it again if only a detail was wrong. The entries are also one of the
accountant's files on the Reports page.

## Supplier bills

A bill records what a shop owes a supplier, and by when. It is on the
**Bills** page.

![The Bills page: bills to pay, with what is due this week](shots/bills.png 'The Bills page.')

**A bill is owed, not spent.** It does not appear in expenses or in Reports
until it is paid. Paying it, in part or in full, records an expense on the day
the money went out, under the bill's category and supplier. Profit and loss is
the exception: it counts the bill as a cost on the day it is dated, and not
its payments (see [Reports and profit](reports.html#profit-and-loss)).

### Recording and paying a bill

1. **Record bill:** the supplier, category, amount, the bill's date and when
   it is due.
2. When you pay, open the bill and choose **Pay this bill**. Type what you
   paid and the day it went out. A part payment leaves the rest to pay.

A payment cannot be more than is left on the bill, or dated before the bill.

![A bill: what is left to pay, what it was for and its payments](shots/bill.png 'A bill paid in part.')

### Paying a supplier in one go

**Pay supplier** takes one amount for a supplier and settles their open
bills, oldest due first. Each bill it reaches gets its own expense. It is
refused if the amount is more than the supplier is owed.

### Voiding a bill

A bill entered by mistake is voided, with a reason, and stops counting as
owed. A bill with payments cannot be voided until its payments are.

## Repeating bills

A repeating bill is rent, a utility, a subscription or a supplier's regular
charge. An administrator or the owner sets one up on the **Repeating** tab of
the Bills page.

| Setting            | What it means                                                                        |
| ------------------ | ------------------------------------------------------------------------------------ |
| Payee, category    | Who is paid and what it is filed under.                                              |
| How often          | Weekly up to yearly, counted from the first date.                                    |
| Due after          | Days from the start of each period until the bill is due.                            |
| Usual amount       | The amount each time, or none when it varies and is typed in as each bill is added.  |
| Paid automatically | For a direct debit or card: adding the bill also records its payment on the due day. |
| Last bill          | Optional end date. Leave empty if it carries on.                                     |

A bill dated the 29th, 30th or 31st falls on the last day of a shorter month.

![The Repeating tab: periods come due, and the repeating bills set up](shots/bills-repeating.png 'The Repeating tab of the Bills page.')

**Nothing is owed until a period is added.** Statcat never adds a bill by
itself. As each period comes due it is listed on the Bills page, and anyone
who records bills either:

- **adds it**, which makes an ordinary bill for that period, or
- **skips it** with a reason, for a period that was waived or paid some other
  way.

Changing a repeating bill applies to bills added afterwards. How often it
comes and its first date are fixed once a period has been added or skipped; to
change those, set a last date and set up a new one. A repeating bill can be
paused, and resuming skips the periods that passed while it was paused.

A skip made by mistake can be undone by an administrator or the owner:
**Skipped** on the repeating bill lists its skipped periods, and **Undo skip**
(with a reason) lists that period as due again.

A payment toward a bill is an expense under the bill's category and supplier.
It can be corrected in amount or date, but not moved to another category or
supplier.
