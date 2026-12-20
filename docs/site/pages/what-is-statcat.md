Statcat is a dashboard that keeps the books of a small retail business. Staff
record each day's takings, sales and spending; the owner reads the reports.
It is free software under the AGPL-3.0, and every feature is included. There
is no licence key, subscription or paid tier.

![The Days page: each day's revenue and expenses for one shop](shots/days.png 'The Days page, with invented figures.')

## What it keeps

| Area               | What is recorded                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Daily takings      | Counter revenue for each shop, optionally split into named counter lines, and a till check.   |
| Product sales      | Sales of products by weight, by volume or by count, with discounts and returns.               |
| Services           | Services and items the shop does not stock, such as a haircut or a delivery charge.           |
| Sales tax          | The rates the business charges, on invoices, product sales and counter takings.               |
| Expenses and bills | Spending by category, what suppliers are owed, and bills that repeat (rent, utilities).       |
| Other money in     | Money in that is not a sale: the owner's capital, borrowing, refunds and other income.        |
| Stock              | What is on the shelf in each shop: received, sold, moved between shops, counted and adjusted. |
| Credit and loans   | Goods handed over to be paid for later, and cash lent from the business.                      |
| Invoices           | Numbered invoices for buyers and other companies, with sales tax, payments and statements.    |
| Staff pay          | What each person is paid and when, and advances still owed.                                   |
| Reports            | Figures by day, week, month, quarter or year, profit and loss, and exports as CSV and PDF.    |
| Optional extras    | Bank balances, and AI access for an assistant such as Claude, both set up by the owner.       |

The owner switches Products & stock, Delivery checks, Credit and Loans on or
off in [Settings](settings.html). Counter revenue, expenses, reports, search
and corrections are always on.

## How an install is laid out

Statcat is not a website you sign up to. Each business runs its own copy, an
**install**, on a machine it owns:

- **One machine.** A small Linux computer (a mini PC or a Raspberry Pi is
  enough) or a virtual machine, running Docker.
- **One database.** PostgreSQL, on the same machine. It answers only inside
  the machine and is never reachable from the network.
- **As many shops as the business has.** Shops are added in the app, each
  with its own books.
- **Private access.** Staff reach the app over [Tailscale](https://tailscale.com),
  a private network between the business's own devices. Nothing is opened to
  the public internet.
- **Its own backups.** A full backup every week and every change within
  fifteen minutes, sent encrypted to the business's own off-site storage, plus
  a removable drive kept away from the shop.

Day-to-day work needs no outside service and no internet connection. The
install reaches out only to store backups, to look for a newer release, and
for the optional mail and bank features if they are switched on.

## Rules the books keep

These hold everywhere in the app. The database enforces them, so a mistake in
the app cannot break them.

- **Money is whole cents.** Amounts are never rounded silently. A figure the
  app cannot read exactly is refused.
- **Nothing is deleted.** A wrong entry is corrected or voided with a reason,
  and the original stays in the history.
- **Every change is recorded.** The audit trail says who changed what and
  when, and the app itself cannot edit it.
- **Every entry belongs to a shop.** A form opened for one shop cannot save
  into another.
- **A closed period stays closed.** Once a period is closed, nobody changes an
  entry in it without reopening it first, which is recorded too.

## Words these pages use

| Word            | Meaning                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------- |
| Install         | One business's copy of Statcat: one machine, one database.                                      |
| Install machine | The computer the install runs on.                                                               |
| Owner           | The person who runs the business in Statcat. There is one owner role, above administrators.     |
| Shop            | A place the business trades from. Each has its own entries, stock and credit buyers.            |
| Counter line    | An optional named part of a shop's counter revenue, such as a second till.                      |
| Release         | A published version of Statcat, such as `v1.2.3`. Installs run releases, never unreleased code. |
| Tailnet         | The private Tailscale network that the install machine and the staff's devices share.           |

## Where to go next

- To set one up, start with [Before you begin](install.html).
- To learn the app, start with [Signing in](signing-in.html) and
  [Recording a day](daily.html).
