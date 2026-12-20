-- Invented books for the upgrade check (tests/upgrade/upgrade.ts): a little of
-- everything a release must carry across a migration. Every date is in 2197,
-- so nothing here can be mistaken for a real business's books.
--
-- Written against the schema of the latest release. When a migration changes
-- a table this inserts into, keep this file working on the released schema:
-- it is the "before" of every upgrade.
SELECT set_config('app.actor_role', 'owner', false);
-- Entries are dated in 2197, far past the days-ahead limit a real install keeps.
SELECT set_config('statcat.entry_days_ahead', '99999', false);

INSERT INTO business_settings (id, name, timezone) VALUES (1, 'Upgrade Check Goods', 'America/New_York');
INSERT INTO app_users (email, role, display_name) VALUES ('owner@upgrade.invalid', 'owner', 'Upgrade Owner');

INSERT INTO shops (name) VALUES ('Upgrade North'), ('Upgrade South');
INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
  SELECT id, 'Front', 'front', 1 FROM shops WHERE name = 'Upgrade South';

INSERT INTO expense_categories (name, normalized_key) VALUES ('Supplies', 'supplies');
INSERT INTO expense_categories (name, normalized_key, pays_staff) VALUES ('Wages', 'wages', true);
INSERT INTO payees (name, normalized_key) VALUES ('Upgrade Supplier', 'upgrade supplier');
INSERT INTO payee_categories (payee_id, category_id)
  SELECT p.id, c.id FROM payees p, expense_categories c WHERE c.name = 'Supplies';
INSERT INTO staff (name, normalized_key, all_shops) VALUES ('Upgrade Clerk', 'upgrade clerk', true);

-- Counter revenue: twenty days at North, and ten counted in a line at South.
INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), d::date, 10000 + extract(day FROM d)::int * 137
    FROM generate_series(date '2197-01-01', date '2197-01-20', interval '1 day') AS d;
INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade South'), d::date, 5000 + extract(day FROM d)::int * 11
    FROM generate_series(date '2197-01-01', date '2197-01-10', interval '1 day') AS d;
INSERT INTO counter_revenue_lines (daily_revenue_id, line_id, shop_id, business_date, amount_cents)
  SELECT r.id, l.id, r.shop_id, r.business_date, r.amount_cents
    FROM daily_revenue r JOIN revenue_lines l ON l.shop_id = r.shop_id;

INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), d::date, 2500,
         (SELECT id FROM expense_categories WHERE name = 'Supplies'), (SELECT id FROM payees LIMIT 1)
    FROM generate_series(date '2197-01-01', date '2197-01-20', interval '3 day') AS d;
INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, staff_id)
  SELECT id, date '2197-01-15', 40000, (SELECT id FROM expense_categories WHERE name = 'Wages'),
         (SELECT id FROM staff LIMIT 1)
    FROM shops WHERE name = 'Upgrade North';

-- Products: one sold by weight, one by count, with stock received.
INSERT INTO product_types (name, normalized_key, unit_kind) VALUES ('Coffee', 'coffee', 'weight'), ('Candle', 'candle', 'count');
INSERT INTO product_sizes (product_type_id, label, normalized_key, amount, sort_order)
  SELECT id, 'Quarter pound', 'quarter pound', 112, 1 FROM product_types WHERE name = 'Coffee';
-- A count type comes with its "Each" size already.
INSERT INTO brands (name, normalized_key) VALUES ('Upgrade Roasters', 'upgrade roasters');
INSERT INTO varieties (canonical_name, normalized_key) VALUES ('House Blend', 'house blend'), ('Tall Taper', 'tall taper');
INSERT INTO products (product_type_id, brand_id, variety_id, cost_cents)
  SELECT t.id, (SELECT id FROM brands LIMIT 1), v.id, CASE t.unit_kind WHEN 'weight' THEN 4800 ELSE 350 END
    FROM product_types t JOIN varieties v
      ON (t.name, v.canonical_name) IN (('Coffee', 'House Blend'), ('Candle', 'Tall Taper'));
INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, cost_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-02', p.id, 'receipt',
         CASE t.unit_kind WHEN 'weight' THEN 4480 ELSE 40 END, 1000
    FROM products p JOIN product_types t ON t.id = p.product_type_id;

-- A bulk sale of each, bought on credit by a buyer who pays some back.
INSERT INTO bulk_sales (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-05', p.id, p.brand_id, p.variety_id,
         s.id, s.label, s.amount, 2, 3000
    FROM products p JOIN product_sizes s ON s.product_type_id = p.product_type_id;
INSERT INTO buyers (shop_id, name, normalized_key)
  SELECT id, 'Upgrade Buyer', 'upgrade buyer' FROM shops WHERE name = 'Upgrade North';
INSERT INTO deferred_sales (shop_id, business_date, buyer_id, brand_id, variety_id, product_id, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT b.shop_id, date '2197-01-06', b.id, p.brand_id, p.variety_id, p.id, s.id, s.label, s.amount, 3, 2500
    FROM buyers b, products p JOIN product_sizes s ON s.product_type_id = p.product_type_id;
INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents)
  SELECT shop_id, id, date '2197-01-12', 1500 FROM deferred_sales;

-- A cash loan, repaid past its principal so some of it is interest.
INSERT INTO cash_loans (shop_id, business_date, buyer_id, principal_cents, interest_cents)
  SELECT shop_id, date '2197-01-03', id, 20000, 2000 FROM buyers;
INSERT INTO loan_repayments (shop_id, cash_loan_id, business_date, amount_cents)
  SELECT shop_id, id, date '2197-01-10', 12000 FROM cash_loans
  UNION ALL SELECT shop_id, id, date '2197-01-17', 9000 FROM cash_loans;

-- A product with variants: stock received of each, some moved to the other
-- shop, and one sold.
INSERT INTO product_types (name, normalized_key, unit_kind) VALUES ('Shirt', 'shirt', 'count');
INSERT INTO varieties (canonical_name, normalized_key) VALUES ('Plain Tee', 'plain tee');
INSERT INTO products (product_type_id, brand_id, variety_id, cost_cents)
  SELECT t.id, (SELECT id FROM brands LIMIT 1), v.id, 900
    FROM product_types t, varieties v WHERE t.name = 'Shirt' AND v.canonical_name = 'Plain Tee';
INSERT INTO product_variants (product_id, label, normalized_key, sort_order)
  SELECT p.id, v.label, lower(v.label), v.sort_order
    FROM products p JOIN product_types t ON t.id = p.product_type_id AND t.name = 'Shirt',
         (VALUES ('Small', 1), ('Medium', 2)) AS v (label, sort_order);
INSERT INTO stock_movements (shop_id, business_date, product_id, variant_id, kind, amount, cost_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-09', v.product_id, v.id, 'receipt', 30, 900
    FROM product_variants v;
INSERT INTO stock_movements (shop_id, to_shop_id, business_date, product_id, variant_id, kind, amount)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), (SELECT id FROM shops WHERE name = 'Upgrade South'),
         date '2197-01-11', v.product_id, v.id, 'transfer', 12
    FROM product_variants v WHERE v.label = 'Small';
INSERT INTO bulk_sales (shop_id, business_date, product_id, brand_id, variety_id, variant_id, variant_label, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-13', p.id, p.brand_id, p.variety_id,
         v.id, v.label, s.id, s.label, s.amount, 4, 1800
    FROM product_variants v JOIN products p ON p.id = v.product_id
    JOIN product_sizes s ON s.product_type_id = p.product_type_id WHERE v.label = 'Medium';

-- Invoices: a cash one with sales tax and a delivery charge, and a credit one
-- to the buyer.
INSERT INTO tax_rates (name, percent) VALUES ('Upgrade Tax', 7.5);
INSERT INTO invoices (shop_id, business_date, kind, status, tax_rate_id)
  SELECT id, date '2197-01-14', 'cash', 'issued', (SELECT id FROM tax_rates LIMIT 1)
    FROM shops WHERE name = 'Upgrade North';
INSERT INTO bulk_sales (shop_id, business_date, invoice_id, product_id, brand_id, variety_id, size_id, size_label, size_amount, quantity, unit_price_cents, tax_percent)
  SELECT i.shop_id, i.business_date, i.id, p.id, p.brand_id, p.variety_id, s.id, s.label, s.amount, 5, 700, i.tax_percent
    FROM invoices i, products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id
   WHERE i.kind = 'cash' AND t.name = 'Candle';
INSERT INTO bulk_sales (shop_id, business_date, invoice_id, charge_label, quantity, unit_price_cents, tax_percent)
  SELECT shop_id, business_date, id, 'Delivery', 1, 1500, tax_percent FROM invoices WHERE kind = 'cash';
INSERT INTO invoices (shop_id, business_date, kind, status, buyer_id, buyer_source_text, due_date)
  SELECT shop_id, date '2197-01-16', 'credit', 'issued', id, name, date '2197-02-15' FROM buyers;
INSERT INTO deferred_sales (shop_id, business_date, invoice_id, buyer_id, buyer_source_text, due_date, brand_id, variety_id, product_id, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT i.shop_id, i.business_date, i.id, i.buyer_id, i.buyer_source_text, i.due_date, p.brand_id, p.variety_id, p.id,
         s.id, s.label, s.amount, 2, 750
    FROM invoices i, products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id
   WHERE i.kind = 'credit' AND t.name = 'Candle';

-- What later migrations added (0018 to 0049), so an upgrade from v0.1.0 is
-- checked against them too.

-- The owner works in both shops; the clerk has pay terms and works at North.
INSERT INTO user_shops (user_id, shop_id) SELECT u.id, s.id FROM app_users u, shops s;
INSERT INTO staff (name, normalized_key, pay_cents, pay_cycle, started_on)
  VALUES ('Upgrade Baker', 'upgrade baker', 12000, 'weekly', date '2197-01-01');
INSERT INTO staff_shops (staff_id, shop_id)
  SELECT st.id, s.id FROM staff st, shops s WHERE st.name = 'Upgrade Baker' AND s.name = 'Upgrade North';
INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, staff_id)
  SELECT s.id, date '2197-01-16', 12000, (SELECT id FROM expense_categories WHERE name = 'Wages'), st.id
    FROM shops s, staff st WHERE s.name = 'Upgrade North' AND st.name = 'Upgrade Baker';

-- Sales tax in South's counter line, from the 11th on.
UPDATE revenue_lines SET tax_rate_id = (SELECT id FROM tax_rates LIMIT 1) WHERE name = 'Front';
INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
  SELECT id, date '2197-01-11', 10750 FROM shops WHERE name = 'Upgrade South';
INSERT INTO counter_revenue_lines (daily_revenue_id, line_id, shop_id, business_date, amount_cents)
  SELECT r.id, l.id, r.shop_id, r.business_date, r.amount_cents
    FROM daily_revenue r JOIN revenue_lines l ON l.shop_id = r.shop_id WHERE r.business_date = date '2197-01-11';

-- Saved prices, and a later cost for the candle (its cost history).
INSERT INTO product_prices (product_id, size_id, price_cents)
  SELECT p.id, s.id, 1200 FROM products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id WHERE t.name = 'Candle';
UPDATE products SET cost_cents = 375
  WHERE product_type_id = (SELECT id FROM product_types WHERE name = 'Candle');

-- A supplier's bill, part paid; a repeating bill; a refund and money put in.
INSERT INTO supplier_bills (shop_id, business_date, due_date, payee_id, category_id, reference, amount_cents)
  SELECT s.id, date '2197-01-09', date '2197-02-08', p.id, c.id, 'UPG-1', 30000
    FROM shops s, payees p, expense_categories c WHERE s.name = 'Upgrade North' AND c.name = 'Supplies';
INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, bill_id)
  SELECT shop_id, date '2197-01-18', 12500, category_id, payee_id, id FROM supplier_bills;
INSERT INTO bill_schedules (shop_id, payee_id, category_id, cycle, first_date, due_days, amount_cents)
  SELECT s.id, p.id, c.id, 'monthly', date '2197-01-01', 14, 8000
    FROM shops s, payees p, expense_categories c WHERE s.name = 'Upgrade North' AND c.name = 'Supplies';
INSERT INTO bill_schedule_skips (schedule_id, period_date, reason)
  SELECT id, date '2197-02-01', 'Shop closed that month' FROM bill_schedules;
INSERT INTO money_in (shop_id, business_date, kind, amount_cents, payee_id, category_id)
  SELECT s.id, date '2197-01-19', 'refund', 900, p.id, c.id
    FROM shops s, payees p, expense_categories c WHERE s.name = 'Upgrade North' AND c.name = 'Supplies';
INSERT INTO money_in (shop_id, business_date, kind, amount_cents)
  SELECT id, date '2197-01-08', 'capital', 50000 FROM shops WHERE name = 'Upgrade North';

-- A return of part of a product sale, and a till checked one day.
INSERT INTO sale_returns (shop_id, business_date, bulk_sale_id, quantity, refund_cents, refund_tax_cents, refund_method, restock, reason)
  SELECT b.shop_id, date '2197-01-14', b.id, 1, 0, 0, 'cash', true, 'Wrong size'
    FROM bulk_sales b WHERE b.variant_label = 'Medium';
INSERT INTO till_checks (shop_id, business_date, float_cents, cash_in_cents, cash_out_cents, counted_cents)
  SELECT id, date '2197-01-20', 10000, 12740, 2500, 20190 FROM shops WHERE name = 'Upgrade North';

-- A stocktake of the shirts at South, and sales from a count of the candles.
INSERT INTO stocktakes (shop_id, business_date, kind)
  SELECT id, date '2197-01-12', 'count' FROM shops WHERE name = 'Upgrade South';
INSERT INTO stocktake_lines (stocktake_id, product_id, variant_id, expected_amount, counted_amount)
  SELECT t.id, v.product_id, v.id, 0, 11
    FROM stocktakes t, product_variants v WHERE t.kind = 'count' AND v.label = 'Small';
INSERT INTO stocktakes (shop_id, business_date, kind)
  SELECT id, date '2197-01-20', 'sales' FROM shops WHERE name = 'Upgrade North';
INSERT INTO bulk_sales (shop_id, business_date, stocktake_id, product_id, brand_id, variety_id, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT t.shop_id, t.business_date, t.id, p.id, p.brand_id, p.variety_id, s.id, s.label, s.amount, x.quantity, x.price
    FROM stocktakes t, products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types ty ON ty.id = p.product_type_id,
    (VALUES (3, 1200), (1, 0)) AS x (quantity, price)
   WHERE t.kind = 'sales' AND ty.name = 'Candle';
INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, reason, stocktake_id, notes)
  SELECT t.shop_id, t.business_date, p.id, 'adjustment', -1, 'damaged', t.id, 'Dropped'
    FROM stocktakes t, products p JOIN product_types ty ON ty.id = p.product_type_id
   WHERE t.kind = 'sales' AND ty.name = 'Candle';
INSERT INTO stocktake_lines (stocktake_id, product_id, expected_amount, counted_amount, sold_amount, given_amount, damaged_amount)
  SELECT t.id, p.id, 0, (SELECT sum(amount) FROM dated_stock_effects e
                          WHERE e.shop_id = t.shop_id AND e.product_id = p.id AND e.business_date <= t.business_date),
         3, 1, 1
    FROM stocktakes t, products p JOIN product_types ty ON ty.id = p.product_type_id
   WHERE t.kind = 'sales' AND ty.name = 'Candle';

-- A bank account, assigned to North, with two balances read.
-- A placeholder, not a sealed credential: nothing here can reach a bank.
INSERT INTO bank_links (access_sealed) VALUES ('upgrade-check-placeholder-' || repeat('0', 40));
INSERT INTO bank_accounts (link_id, remote_id, name, currency, balance_cents, available_cents, balance_at, shop_id)
  SELECT l.id, 'upgrade-account', 'Upgrade Checking', 'USD', 240000, 235000, timestamptz '2197-01-20 18:00Z', s.id
    FROM bank_links l, shops s WHERE s.name = 'Upgrade North';
INSERT INTO bank_balances (account_id, balance_cents, available_cents, balance_at)
  SELECT id, b.cents, b.cents - 5000, b.at FROM bank_accounts,
    (VALUES (230000, timestamptz '2197-01-19 18:00Z'), (240000, timestamptz '2197-01-20 18:00Z')) AS b (cents, at);

-- What the six-business fixes added (0050 to 0054).

-- Prices that include sales tax, a product type taxed at sale, and a charge
-- rung up on the day with no stock.
UPDATE business_settings SET prices_include_tax = true WHERE id = 1;
UPDATE product_types SET tax_rate_id = (SELECT id FROM tax_rates LIMIT 1) WHERE name = 'Candle';
INSERT INTO bulk_sales (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-19', p.id, p.brand_id, p.variety_id,
         s.id, s.label, s.amount, 2, 1075
    FROM products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id WHERE t.name = 'Candle';
INSERT INTO bulk_sales (shop_id, business_date, charge_label, quantity, unit_price_cents, tax_rate_id)
  SELECT id, date '2197-01-19', 'Gift wrapping', 3, 250, (SELECT id FROM tax_rates LIMIT 1)
    FROM shops WHERE name = 'Upgrade South';

-- A type measured by volume, received and sold by the bottle.
INSERT INTO product_types (name, normalized_key, unit_kind) VALUES ('Olive Oil', 'olive oil', 'volume');
INSERT INTO product_sizes (product_type_id, label, normalized_key, amount, sort_order)
  SELECT id, 'Bottle', 'bottle', 500, 1 FROM product_types WHERE name = 'Olive Oil';
INSERT INTO varieties (canonical_name, normalized_key) VALUES ('Extra Virgin', 'extra virgin');
INSERT INTO products (product_type_id, brand_id, variety_id, cost_cents)
  SELECT t.id, (SELECT id FROM brands LIMIT 1), v.id, 1400
    FROM product_types t, varieties v WHERE t.name = 'Olive Oil' AND v.canonical_name = 'Extra Virgin';
INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, cost_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-15', p.id, 'receipt', 6000, 8400
    FROM products p JOIN product_types t ON t.id = p.product_type_id WHERE t.name = 'Olive Oil';
INSERT INTO bulk_sales (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label, size_amount, quantity, unit_price_cents)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-17', p.id, p.brand_id, p.variety_id,
         s.id, s.label, s.amount, 3, 1600
    FROM products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id WHERE t.name = 'Olive Oil';

-- Tips taken at South's counter and held for the staff, not revenue.
INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order, held_for_others)
  SELECT id, 'Tips', 'tips', 2, true FROM shops WHERE name = 'Upgrade South';
INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
  SELECT id, date '2197-01-12', 9500 FROM shops WHERE name = 'Upgrade South';
INSERT INTO counter_revenue_lines (daily_revenue_id, line_id, shop_id, business_date, amount_cents)
  SELECT r.id, l.id, r.shop_id, r.business_date, CASE l.name WHEN 'Tips' THEN 1500 ELSE 8000 END
    FROM daily_revenue r JOIN revenue_lines l ON l.shop_id = r.shop_id WHERE r.business_date = date '2197-01-12';

-- Income that is revenue but not a sale.
INSERT INTO money_in (shop_id, business_date, kind, amount_cents, notes)
  SELECT id, date '2197-01-18', 'income', 6000, 'Booking fee' FROM shops WHERE name = 'Upgrade North';

-- A pack receipt, and the first week closed.
INSERT INTO pack_receipts (shop_id, business_date, brand_id, variety_id, product_id, size_id, size_label, size_amount, expected_quantity, actual_quantity)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-08', p.brand_id, p.variety_id, p.id,
         s.id, s.label, s.amount, 24, 23
    FROM products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id WHERE t.unit_kind = 'count';
INSERT INTO closed_periods (shop_id, period_start, period_end, note)
  SELECT id, date '2197-01-01', date '2197-01-07', 'First week' FROM shops;
