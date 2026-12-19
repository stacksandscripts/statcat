-- Invented rows for the backup and restore drill (tests/drill/backup-restore.sh).
-- One shop, one category, one payee, twenty days of revenue and seven expenses,
-- all in 2197 so nothing here can be mistaken for a real business's books.
INSERT INTO shops (name) VALUES ('Drill Shop');
INSERT INTO expense_categories (name, normalized_key) VALUES ('Supplies', 'supplies');
INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
  SELECT (SELECT id FROM shops LIMIT 1), d::date, 10000 + (extract(day from d)::int * 137)
    FROM generate_series(date '2197-01-01', date '2197-01-20', interval '1 day') AS d;
INSERT INTO payees (name, normalized_key) VALUES ('Drill Supplier', 'drill supplier');
INSERT INTO payee_categories (payee_id, category_id)
  SELECT (SELECT id FROM payees LIMIT 1), (SELECT id FROM expense_categories LIMIT 1);
INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
  SELECT (SELECT id FROM shops LIMIT 1), d::date, 2500, (SELECT id FROM expense_categories LIMIT 1),
         (SELECT id FROM payees LIMIT 1)
    FROM generate_series(date '2197-01-01', date '2197-01-20', interval '3 day') AS d;
