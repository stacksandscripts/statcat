An install holds every shop the business has. Each shop keeps its own entries,
stock and credit buyers, and wears its own colour so everyone can see at a
glance which shop they are recording in.

![The Shops page, with two shops and their counter lines](shots/shops.png 'The Shops page. Only the owner sees it.')

## Adding and changing shops

The owner manages shops on the **Shops** page, under **Admin** in the menu.

- **Add a shop.** Give it a name. It trades from today and takes the first of
  the eight colours that no other trading shop wears.
- **Rename or recolour** a shop at any time. Its entries follow it.
- **Retire a shop** that has stopped trading. Nothing new can be recorded
  there, every entry and report is kept, and it can be reactivated later. A
  shop that still holds stock cannot be retired: move or adjust the stock
  first. The last trading shop cannot be retired.

## What is shared and what is not

| Kept per shop                      | Shared by every shop                             |
| ---------------------------------- | ------------------------------------------------ |
| Revenue, sales, expenses and bills | Brands, product names and product types          |
| Stock on hand                      | Expense categories and payees                    |
| Credit buyers and what they owe    | Selling prices and product costs                 |
| Closed periods                     | Business settings, tax rates and invoice numbers |

Reports are for the shop you are signed in to. To see another shop, change
shop from the menu.

## Counter lines

A shop can split its counter revenue into named **lines**, for example a
second till or a separate counter. This is optional.

- With lines, the day's counter revenue is typed per line and the day's figure
  is their sum. Reports, the PDF and the CSV show each line.
- With no lines, the shop records one counter figure a day.
- A retired line stays on the days that used it, and can be put back.

![A shop's counter lines, one of them held for others](shots/shop-lines.png "A shop's counter lines. Card tips are held for others.")

### Sales tax in a line's takings

If the prices at the counter include sales tax, choose **Sales with** the tax
under **Takings** beside the line's name, and save. The rates offered are the
ones in **Settings → Sales tax rates**.

- Staff keep typing what the line took, tax and all. Statcat works out the tax
  in it: takings of 110.00 with a 10% tax in them are 100.00 of revenue and
  10.00 of tax.
- The tax is left out of revenue everywhere and added to **Sales tax
  collected** on the Reports page.
- Each day keeps the rate it was recorded under. Changing a line's tax, or a
  rate's percent, changes days recorded from then on. Days already recorded
  stay as they were, including every day recorded before the tax was chosen.
- A shop that records one counter figure a day has no line to put a tax on.
  Add a line for it first.

### Tips and money held for others

Some of what the till takes may not be the business's: card tips for staff,
a share collected for performers, a deposit held for someone. Give it a line
of its own, choose **Held for others, such as tips** under **Takings**, and
save.

- Staff type what the line took, as with any line. Its takings are counted
  in the day's total but left out of revenue: a day of 100.00 of food and
  15.00 of tips is 100.00 of revenue.
- A held line carries no sales tax.
- The Reports page lists what each held line took under **Held for others**,
  and the counter revenue download has a **Held for others** column.
- To pay it out, record an expense in a category marked as not a cost (Lists
  → Expense categories), such as "Tips paid out". The money leaves the books
  without lowering profit.
- As with tax, each day keeps what its line was when it was recorded, so
  changing a line changes days recorded from then on.

## Who works where

The owner works in every shop. For everyone else, the owner chooses the shops
on the **Accounts** page: particular shops, or every shop including ones added
later.

- At sign-in and on the change-shop page, a person is offered only their own
  shops.
- The database refuses an entry, correction or void in a shop the account does
  not work in.
- Someone kept to some shops sees stock only for those shops.
- Stock may be sent to any trading shop, including one the sender does not
  work in.

## A business with one shop

Nobody is asked which shop they are at when there is only one, and the
change-shop link is left out of the menu. Adding a second shop later does not
move anyone who is already signed in; they are asked at their next sign-in.
