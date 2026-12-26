The pages under **Admin** in the menu are where the business itself is set
up. Each person sees only the ones their role can open.

| Page      | Who          | For                                                             |
| --------- | ------------ | --------------------------------------------------------------- |
| Periods   | Admin, owner | Closing and reopening periods.                                  |
| Import    | Admin, owner | Adding many days or expenses from a CSV file.                   |
| Backups   | Admin, owner | Checking the backups are running.                               |
| Accounts  | Admin, owner | Who has access. Only the owner adds accounts.                   |
| Lists     | Everyone     | Buyers, brands, product names, categories, staff, payees.       |
| Shops     | Owner        | Shops and counter lines.                                        |
| Settings  | Owner        | The business, features, invoices, tax, logo and bank.           |
| AI access | Owner        | Keys for an AI assistant ([AI assistants](ai-assistants.html)). |

## Business settings

![The Settings page](shots/settings.png 'Settings, seen by the owner.')

| Setting           | What it does                                                                         |
| ----------------- | ------------------------------------------------------------------------------------ |
| Name              | Shown in the menu, on sign-in, and at the top of every export and PDF.               |
| Short name        | Optional, for tight spots: the browser tab, the phone header and a home-screen icon. |
| Currency          | The money the books count in. Fixed once any money is recorded.                      |
| Locale            | Where the currency sign goes and how thousands are grouped.                          |
| Timezone          | Decides which day "today" is, and the times shown beside entries.                    |
| The day ends at   | Midnight, or an hour of the morning for a business open past midnight.               |
| Grams in an ounce | 28 or 28.35. Fixed once a weight is recorded.                                        |
| Accent colour     | The colour of links and highlights.                                                  |
| Logo              | PNG, JPEG or WebP up to 512 KB, shown beside the name and at the top of every PDF.   |

### A day that ends after midnight

A bar or club that trades until 4am wants the night's sales on one day. Set
**The day ends at** to an hour after closing, such as 6:00 am. Until then,
"today" is still the day the night began: **Record today** opens it, new
entries start on it, and the latest date an entry can take counts from it.
Most shops leave it at Midnight. Changing it moves no entry already recorded.

Branding comes from here. The business's name and logo appear throughout the
app and on every document; Statcat's own name appears only as a small
"Powered by Statcat" line and on the sign-in page.

## Features

The owner switches these on or off: **Products & stock**, **Delivery checks**,
**Credit** and **Loans**.

- A switched-off feature has no menu link and its pages cannot be opened.
- Everything it already recorded stays in reports and search, and can still be
  corrected.
- Credit and Delivery checks need Products & stock.
- With Products & stock switched off, a day's page still takes
  [sales without stock](daily.html#sales-without-stock), such as services.
- Credit and Loans cannot be switched off while money is owed on them.

## Invoices and tax

- **Invoice numbers:** the prefix and the next number.
- **Invoice details:** who the business is on an invoice.
- **Sales tax rates:** the rates an invoice can charge, and which one a new
  invoice starts with. The same rates are offered for the
  [tax in a counter line's takings](shops.html#sales-tax-in-a-lines-takings),
  chosen on the Shops page, and for the
  [tax on a product type](stock.html#sales-tax-on-a-product-type).
- **Prices:** whether a product's price already includes its sales
  tax (VAT, GST) or has the tax added on top (US sales tax). Sales already
  recorded keep the tax they had.

See [Invoices](invoices.html).

## Statcat version

Settings shows which release the install runs and whether a newer one is out.
The install checks once a day and never updates unless you ask.

When a newer release is out, the top of Settings says so and shows **Update
now**. It backs up first and takes a few minutes. The steps, and what each
message means, are in [Update to a new release](update.html).

## Accounts

![The Accounts page: who has access, their roles and shops](shots/accounts.png 'The Accounts page.')

Only the owner adds accounts.

1. Choose **Add account** and type the person's name and email address.
2. Choose their [role](roles.html) and the shops they work in. With more than
   one shop, an account must be given at least one.
3. Copy the **setup link** and give it to them directly. Nothing is emailed.
   The link is shown once, works once, and then expires. They use it to choose
   their own password.

For an existing account, the page offers:

- **Change role** and **Change shops** (owner).
- **Issue a link**, a one-time link for a forgotten password.
- **End this session**, which signs one device out straight away.
- **Suspend**, which stops the account signing in and ends its sessions.
  Nothing the person recorded is changed or removed. Only the owner can
  restore a suspended account. You cannot suspend your own.

## Lists

The **Lists** page holds the names the forms choose from: buyers, brands,
product names, expense categories, staff and payees.

![The Lists page, open on buyers](shots/lists.png 'The Lists page.')

- **Add** and **rename** entries. Entries already recorded keep the name they
  were written with.
- **Retire** an entry so it is no longer offered. It can be restored.
- **Reorder** a list to set the order forms show it in.
- **Merge** two entries that are the same thing (administrators and the
  owner). Every entry linked to one moves to the other. A merge cannot be
  undone.

Some lists hold more:

- **Buyers:** billing details printed under "Bill to" on invoices, payment
  terms, and whether the buyer is exempt from sales tax.
- **Payees:** which expense categories each is paid under.
- **Expense categories:** whether the category pays staff, and how profit and
  loss treats it: a running cost, stock bought, or not a business cost (owner
  drawings, tax paid over, loans repaid). All are the owner's to set.

## Importing from a CSV file

**Import** adds many days of counter revenue, or many expenses, from a
spreadsheet saved as CSV.

1. Download the **template** for daily revenue or for expenses from the page.
2. Fill it in. Dates are `YYYY-MM-DD`, like `2026-03-31`. Amounts are plain
   numbers, like `1234.50`.
3. Upload it. Every row is checked first and every problem is listed with its
   row number.
4. Fix the file and check again until it is clean, then import.

![A checked file, with each problem and its row number](shots/import.png 'A file checked before anything is saved.')

**The file is saved whole or not at all.** Categories, payees and staff must
already be on the Lists page, spelled the same; a file never adds one.
Imported rows are ordinary entries and are corrected or voided like any other.

## The Backups page

**Backups** shows whether the install's backups are running: how fresh each
copy is, and every recent attempt.

![The Backups page: both copies current, and when each last ran](shots/backups.png 'The Backups page.')

Under **Storage** it shows how much space the books take and how fast they
grow, how much room the install machine's disk has left (and roughly how long
that lasts at the current rate), what Backblaze holds, and how full the backup
drive was when it was last plugged in. A full disk stops the database and the
backups with it, so the owner is also emailed every day the disk is nearly
full.

If a copy is stale, or the disk or drive is nearly full, tell whoever looks
after the install machine. A failed backup also emails the owner. See
[Backups and restoring](backups.html).

## Bank balances

Optional. The owner can see what each of the business's bank accounts holds
on the **Bank** page, read through SimpleFIN Bridge, a service the business
pays for itself.

1. Check that SimpleFIN Bridge supports the business's banks.
2. In **Settings → Bank balances**, choose **Connect a bank** and follow the
   steps there. A setup token is pasted once.
3. On the Bank page, hide accounts that are not the business's, or give an
   account to one shop.

![The Bank page: the total, the balance by shop and each account](shots/bank.png 'The Bank page. Only the owner sees it.')

Statcat reads balances only, never transactions, and asks at most once an
hour. Only the owner sees them, and nothing in the books depends on them. The
connection is stored encrypted on the install machine.
