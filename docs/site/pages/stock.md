Products & stock is a feature the owner can switch on or off. With it on, the
**Stock** page holds the product catalogue and what each shop has on hand.

![The Stock page: totals, the product catalogue and recent stock entries](shots/stock.png 'The Stock page.')

## How products are described

| Part         | What it is                                                                    | Example                             |
| ------------ | ----------------------------------------------------------------------------- | ----------------------------------- |
| Product type | A group of products, and whether they are sold **by weight** or **by count**. | Coffee beans (weight), Mugs (count) |
| Unit         | For a weight type, the unit stock is shown and typed in: g, kg, oz or lb.     | kg                                  |
| Size         | What a sale can be of. Count types sell each, and in any packs you add.       | 250 g bag, Each, Case of 12         |
| Product      | One thing the shop sells: a name, a brand, a type and a cost.                 | House blend, by Northside           |
| Variant      | An optional split of one product, each with its own stock.                    | Small, Medium, Large                |

Start by adding a **product type**, then its sizes, then products of that
type. Whether a type is sold by weight or by count, and its unit, are fixed
once a product uses it.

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
