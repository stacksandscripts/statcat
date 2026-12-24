Products & stock is a feature the owner can switch on or off. With it on, the
**Stock** page holds the product catalogue and what each shop has on hand.

![The Stock page: totals, the product catalogue and recent stock entries](shots/stock.png 'The Stock page.')

## How products are described

| Part         | What it is                                                                                                   | Example                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Product type | A group of products, and whether they are sold **by weight**, **by volume** or **by count**.                 | Coffee beans (weight), Olive oil (volume), Mugs (count) |
| Unit         | For a weight type, the unit stock is shown and typed in: g, kg, oz or lb. For a volume type: ml, L or fl oz. | kg, fl oz                                               |
| Size         | What a sale can be of. Count types sell each, and in any packs you add.                                      | 250 g bag, Each, Case of 12                             |
| Product      | One thing the shop sells: a name, a brand, a type and a cost.                                                | House blend, by Northside                               |
| Variant      | An optional split of one product, each with its own stock.                                                   | Small, Medium, Large                                    |

Start by adding a **product type**, then its sizes, then products of that
type. Whether a type is sold by weight, by volume or by count, and its unit,
are fixed once a product uses it.

### Products sold by volume

Choose **By volume (ml, L, fl oz)** under **Sold** when adding a type, for
anything poured or filled: spirits, oils, syrups, tinctures. Pick what amounts
are typed in (millilitres, litres or fluid ounces) and what the cost is per.
Stock is kept in millilitres, so a 750 ml bottle and 25.4 fl oz are the same
kind of amount and add up.

A fluid ounce here is the US one, taken as 29.57 ml so that amounts stay
exact: up to one decimal (1.5 fl oz). Millilitres and litres take up to three.
A volume type can have sizes (a 750 ml bottle, a 1 L carton), and can be sold
by the amount poured at a price per unit, as a weight type is sold by weight.

### Sales tax on a product type

If the business charges sales tax (Settings → Sales tax), the owner can say
which tax a type's sales charge: **Manage type**, then **Sales tax**, then
**Save tax**. Every product sale of that type off an invoice then carries it.
Invoices keep their own tax.

Settings → Sales tax → **Prices** says how a price is read:

- **Have the tax added on top** (as with US sales tax): a $10.00 sale at 8%
  is $10.00 of revenue and $0.80 of tax.
- **Already include the tax** (as with VAT or GST): a $10.80 sale at 8% is
  $10.00 of revenue and $0.80 of tax.

Each sale keeps the tax it was made under, so changing the type's tax, the
rate, or how prices are read changes only the sales recorded after it. The tax
is shown in the report's **Sales tax collected**, and a cash refund takes its
share back off.

Brand is required on every product. Brands and product names are kept on the
Lists page, so the same spelling is used everywhere.

## Cost and selling prices

- **Cost** is what the shop paid, per unit of the type. Receiving stock can
  update it. Only the owner sees costs and the profit worked out from them.
- **Selling prices** can be saved for each size, and per unit of weight, by an
  administrator or the owner. A sale form starts with the saved price, and
  whoever records the sale can still change it. The sale keeps what it
  actually charged.
- Costs and prices are the same in every shop.

## Receiving stock

**Receive stock** adds a quantity to the shop you are in. Optionally type the
cost, which becomes the product's cost for sales from then on.

Stock goes down when a sale or an issued invoice takes it. It never goes below
zero.

## Moving stock between shops

Each shop sells only its own stock. **Move stock** takes a
quantity out of the shop you are in and adds it to the shop you choose, in one
step.

## Adjusting a count

When the shelf and the books disagree, **Adjust count** records the
difference: a minus for less than the app shows, a plus for more. Every
adjustment says why:

| Reason           | Use it when                                  |
| ---------------- | -------------------------------------------- |
| Recounted        | A count found a different quantity.          |
| Damaged          | Goods were broken or spoiled.                |
| Expired          | Goods passed their date.                     |
| Stolen           | Goods were taken.                            |
| Used in the shop | The shop used the goods itself.              |
| Found            | Goods turned up that the books did not show. |
| Entered wrongly  | An earlier entry was mistyped.               |
| Other            | Anything else. Say what in the note.         |

The Reports page adds adjustments up by reason.

## Counting the whole shelf

**Count stock** opens a stocktake: one list of every product, showing what the
books expect. Type what you counted beside each. A count dated an earlier
day is compared with the stock at the end of that day.

![A stocktake: expected quantity, counted quantity and the difference](shots/stock-count.png 'Counting stock.')

- A count in progress is kept on the device, so you can walk the shelves with
  a phone.
- Saving writes an adjustment for each difference, with the reason
  "Recounted", and keeps a record of the count.
- A saved count is fixed. If a line was counted wrongly, correct or void its
  adjustment.

![A saved count: what differed from the books, and what matched](shots/stock-count-saved.png 'A saved count.')

## Sales from a count

For a shop that does not write each sale down while it trades, such as a bar
on a busy night or a market stall, **Sales from a count** records the day's
sales from what is left at the end. It is on Products & stock, and as
**From a count** beside a day's product sales.

![Sales from a count: what is left, given away and damaged, and what sold](shots/stock-count-sales.png 'Sales from a count.')

1. Choose the day the sales go on. The books are shown as they stood at its
   end, so a delivery the next morning is not counted.
2. Beside each product you count, type what is **Left**. Anything given away
   free goes in **Given away**, anything broken or spoiled in **Damaged**.
3. The **Price** starts at the product's saved price. Change it if the night's
   price was different.
4. Each row shows what sold and its takings as you type. **Record sales**
   saves them.

For example: 50 bottles came in that morning, and at close none are left.
Type 0 beside them and a price of 400.00, and one product sale of 50 at
400.00, $20,000.00, goes on that day.

- What sold becomes ordinary product sales on that day's page, at cost for
  the owner, and each can be corrected or voided there like any other sale.
- What was given away is a sale at $0.00, so it is counted but brings in
  nothing. What was damaged is an adjustment with the reason "Damaged".
- Products left blank are not changed. A count more than the books hold is
  refused: receive the missing stock first, or use **Count stock**.
- A shop open past midnight can set **The day ends at** in Settings, so a
  count at 4 am goes on the night before.

## Variants

A product can be split into variants, such as sizes or colours, each with its
own stock. Once a product has a variant, every sale, receipt and count names
one. Add the first variant while the product has nothing on hand.

## Retiring

Products, sizes, variants and types are retired, never deleted. Past entries
keep them, and each can be reactivated.

## Delivery checks

Delivery checks are a separate feature, on the **Deliveries** page. A check
records what a supplier promised and what actually arrived, so shortfalls show
up by supplier.

![Delivery checks, with the fill rate by supplier](shots/deliveries.png 'The Deliveries page.')

A delivery check does **not** change stock. Record what arrived on the Stock
page with **Receive stock** as well.
