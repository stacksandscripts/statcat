-- Stock valued at its cost on the day (the accounting review, 2026-12-18;
-- the owner's choice of "cost on that day").
--
-- A product has one cost, and a delivery at a new price replaces it. Profit
-- and loss valued stock at the start and end of any period at that cost as
-- it is today, so a new cost changed the profit of every earlier period,
-- closed ones included.
--
--   product_costs     each cost a product has had, from the day it took
--                     effect. Written only here, when products.cost_cents
--                     changes: the first cost counts from 2000-01-01, the
--                     earliest day an entry can take (as the sales made
--                     before it was known are costed with it), a later one
--                     from the business's day it was set, and the last one
--                     set on a day is that day's.
--   product_cost_on   the cost in force for a product on a day: the last
--                     one that took effect on or before it.
--
-- The history so far is filled in from the audit trail, which has every
-- change of a product's cost and when it was made.
CREATE TABLE "product_costs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_costs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"product_id" bigint NOT NULL,
	"effective_date" date NOT NULL,
	"cost_cents" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_costs_amount" CHECK ("product_costs"."cost_cents" >= 0 and "product_costs"."cost_cents" <= 100000000000)
);
--> statement-breakpoint
ALTER TABLE "product_costs" ADD CONSTRAINT "product_costs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_costs_day_uq" ON "product_costs" USING btree ("product_id","effective_date");
--> statement-breakpoint
CREATE FUNCTION public.record_product_cost() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  day date;
BEGIN
  IF NEW.cost_cents IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.cost_cents IS NOT DISTINCT FROM OLD.cost_cents THEN
    RETURN NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM product_costs WHERE product_id = NEW.id) THEN
    -- Today where the business is; UTC until its settings are saved.
    day := (now() AT TIME ZONE coalesce(
      (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date;
  ELSE
    day := DATE '2000-01-01';
  END IF;

  INSERT INTO product_costs (product_id, effective_date, cost_cents)
  VALUES (NEW.id, day, NEW.cost_cents)
  ON CONFLICT (product_id, effective_date) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER products_cost_history AFTER INSERT OR UPDATE OF cost_cents ON public.products FOR EACH ROW EXECUTE FUNCTION public.record_product_cost();
--> statement-breakpoint
CREATE FUNCTION public.product_cost_on(product bigint, day date) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT c.cost_cents
    FROM product_costs c
   WHERE c.product_id = product AND c.effective_date <= day
   ORDER BY c.effective_date DESC
   LIMIT 1;
$$;
--> statement-breakpoint
-- The history so far: each change of cost the audit trail holds, the first
-- from the start and the rest from the day they were made.
INSERT INTO product_costs (product_id, effective_date, cost_cents)
SELECT DISTINCT ON (product_id, day) product_id, day, cost
  FROM (SELECT a.row_id::bigint AS product_id,
               (a.row_after ->> 'cost_cents')::bigint AS cost,
               CASE WHEN row_number() OVER (PARTITION BY a.row_id ORDER BY a.occurred_at, a.id) = 1
                    THEN DATE '2000-01-01'
                    ELSE (a.occurred_at AT TIME ZONE coalesce(
                           (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date
               END AS day,
               a.occurred_at, a.id
          FROM revenue_audit a
         WHERE a.table_name = 'products'
           AND a.row_after ->> 'cost_cents' IS NOT NULL
           AND a.row_after ->> 'cost_cents' IS DISTINCT FROM a.row_before ->> 'cost_cents'
           AND EXISTS (SELECT 1 FROM products p WHERE p.id::text = a.row_id)) changes
 ORDER BY product_id, day, occurred_at DESC, id DESC;
--> statement-breakpoint
-- A product with a cost and nothing in the trail has had it from the start.
INSERT INTO product_costs (product_id, effective_date, cost_cents)
SELECT p.id, DATE '2000-01-01', p.cost_cents
  FROM products p
 WHERE p.cost_cents IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM product_costs c WHERE c.product_id = p.id);
--> statement-breakpoint
-- And the cost in force today is the product's own, whatever the trail said.
INSERT INTO product_costs (product_id, effective_date, cost_cents)
SELECT p.id,
       (now() AT TIME ZONE coalesce(
         (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date,
       p.cost_cents
  FROM products p
 WHERE p.cost_cents IS NOT NULL
   AND p.cost_cents IS DISTINCT FROM product_cost_on(p.id, DATE '9999-12-31')
ON CONFLICT (product_id, effective_date) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
--> statement-breakpoint
GRANT SELECT ON TABLE public.product_costs TO statcat_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.product_cost_on(bigint, date) TO statcat_app;
