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
INSERT INTO staff (name, normalized_key) VALUES ('Upgrade Clerk', 'upgrade clerk');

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

-- A pack receipt, and the first week closed.
INSERT INTO pack_receipts (shop_id, business_date, brand_id, variety_id, product_id, size_id, size_label, size_amount, expected_quantity, actual_quantity)
  SELECT (SELECT id FROM shops WHERE name = 'Upgrade North'), date '2197-01-08', p.brand_id, p.variety_id, p.id,
         s.id, s.label, s.amount, 24, 23
    FROM products p JOIN product_sizes s ON s.product_type_id = p.product_type_id
    JOIN product_types t ON t.id = p.product_type_id WHERE t.unit_kind = 'count';
INSERT INTO closed_periods (shop_id, period_start, period_end, note)
  SELECT id, date '2197-01-01', date '2197-01-07', 'First week' FROM shops;
