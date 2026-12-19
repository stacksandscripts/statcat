-- A running total of each shop's stock (the owner, 2026-12-03: before the first
-- release rather than after).
--
-- What a shop has of a product was added up from every stock entry and sale
-- ever recorded, on each page that lists products. That grows with the
-- shop's history for good: about 0.65 s for a million sales. stock_balances
-- keeps the total instead, one row per shop, product and variant, moved by
-- the same write that records, corrects or voids the entry.
--
--   * maintain_stock_balance runs after every write to stock_movements,
--     bulk_sales and deferred_sales, before the SC019 check (trigger names
--     sort "_balance" before "_stock"), which now reads the total.
--   * It takes the product's lock first, then its balance rows in a fixed
--     order, so two writes cannot each wait on the other.
--   * The app's role can only read stock_balances; the function runs with
--     the owner's rights, as the audit trail's does.
--   * shop_stock, shop_on_hand, product_on_hand and variant_on_hand answer
--     from the totals. stock_effects still gives the history they came from,
--     and stock_balance_drift lists any total that disagrees with it: none.

CREATE TABLE "stock_balances" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_balances_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"variant_id" bigint,
	"on_hand" numeric(20, 3) DEFAULT '0' NOT NULL,
	CONSTRAINT "stock_balances_key_uq" UNIQUE NULLS NOT DISTINCT("shop_id","product_id","variant_id")
);
--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_balances_product_idx" ON "stock_balances" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "stock_balances_variant_idx" ON "stock_balances" USING btree ("variant_id");
--> statement-breakpoint
-- Every total as the history has it today.
INSERT INTO public.stock_balances (shop_id, product_id, variant_id, on_hand)
SELECT shop_id, product_id, variant_id, sum(amount)
  FROM public.stock_effects
 GROUP BY shop_id, product_id, variant_id;
--> statement-breakpoint
CREATE FUNCTION public.maintain_stock_balance() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  is_movement boolean := TG_TABLE_NAME = 'stock_movements';
  shop_ids bigint[] := '{}';
  product_ids bigint[] := '{}';
  variant_ids bigint[] := '{}';
  amounts numeric[] := '{}';
  r record;
BEGIN
  -- Separate statements, not one CASE: each table has only its own columns,
  -- and PL/pgSQL resolves a field only in a branch it runs.
  IF TG_OP <> 'DELETE' THEN
    IF NEW.voided_at IS NULL THEN
      IF is_movement THEN
        IF NEW.kind = 'transfer' THEN
          shop_ids := shop_ids || ARRAY[NEW.shop_id, NEW.to_shop_id];
          product_ids := product_ids || ARRAY[NEW.product_id, NEW.product_id];
          variant_ids := variant_ids || ARRAY[NEW.variant_id, NEW.variant_id];
          amounts := amounts || ARRAY[-NEW.amount, NEW.amount];
        ELSE
          shop_ids := array_append(shop_ids, NEW.shop_id);
          product_ids := array_append(product_ids, NEW.product_id);
          variant_ids := array_append(variant_ids, NEW.variant_id);
          amounts := array_append(amounts, NEW.amount);
        END IF;
      ELSE
        shop_ids := array_append(shop_ids, NEW.shop_id);
        product_ids := array_append(product_ids, NEW.product_id);
        variant_ids := array_append(variant_ids, NEW.variant_id);
        amounts := array_append(amounts, -(NEW.size_amount * NEW.quantity));
      END IF;
    END IF;
  END IF;
  -- What the row did before is undone.
  IF TG_OP <> 'INSERT' THEN
    IF OLD.voided_at IS NULL THEN
      IF is_movement THEN
        IF OLD.kind = 'transfer' THEN
          shop_ids := shop_ids || ARRAY[OLD.shop_id, OLD.to_shop_id];
          product_ids := product_ids || ARRAY[OLD.product_id, OLD.product_id];
          variant_ids := variant_ids || ARRAY[OLD.variant_id, OLD.variant_id];
          amounts := amounts || ARRAY[OLD.amount, -OLD.amount];
        ELSE
          shop_ids := array_append(shop_ids, OLD.shop_id);
          product_ids := array_append(product_ids, OLD.product_id);
          variant_ids := array_append(variant_ids, OLD.variant_id);
          amounts := array_append(amounts, -OLD.amount);
        END IF;
      ELSE
        shop_ids := array_append(shop_ids, OLD.shop_id);
        product_ids := array_append(product_ids, OLD.product_id);
        variant_ids := array_append(variant_ids, OLD.variant_id);
        amounts := array_append(amounts, OLD.size_amount * OLD.quantity);
      END IF;
    END IF;
  END IF;

  -- The product's lock before its totals, as every other writer takes them.
  PERFORM 1 FROM products
    WHERE id IN (SELECT t.product
                   FROM unnest(shop_ids, product_ids, variant_ids, amounts)
                        AS t(shop, product, variant, delta)
                  GROUP BY t.shop, t.product, t.variant HAVING sum(t.delta) <> 0)
    ORDER BY id
      FOR NO KEY UPDATE;

  FOR r IN
    SELECT t.shop, t.product, t.variant, sum(t.delta) AS delta
      FROM unnest(shop_ids, product_ids, variant_ids, amounts) AS t(shop, product, variant, delta)
     GROUP BY t.shop, t.product, t.variant HAVING sum(t.delta) <> 0
     ORDER BY t.product, t.shop, t.variant NULLS FIRST
  LOOP
    INSERT INTO stock_balances (shop_id, product_id, variant_id, on_hand)
    VALUES (r.shop, r.product, r.variant, r.delta)
    ON CONFLICT ON CONSTRAINT stock_balances_key_uq
    DO UPDATE SET on_hand = stock_balances.on_hand + EXCLUDED.on_hand;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER stock_movements_balance AFTER INSERT OR DELETE OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.maintain_stock_balance();--> statement-breakpoint
CREATE TRIGGER bulk_sales_balance AFTER INSERT OR DELETE OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.maintain_stock_balance();--> statement-breakpoint
CREATE TRIGGER deferred_sales_balance AFTER INSERT OR DELETE OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.maintain_stock_balance();
--> statement-breakpoint
CREATE OR REPLACE VIEW public.shop_stock AS
 SELECT shop_id, product_id, variant_id, on_hand::numeric AS on_hand
   FROM public.stock_balances;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_on_hand(shop bigint, product bigint, variant bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(on_hand), 0)::numeric FROM stock_balances
   WHERE shop_id = shop AND product_id = product
     AND (variant IS NULL OR variant_id = variant);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.product_on_hand(product bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(on_hand), 0)::numeric FROM stock_balances WHERE product_id = product;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.variant_on_hand(variant bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(on_hand), 0)::numeric FROM stock_balances WHERE variant_id = variant;
$$;
--> statement-breakpoint
-- Any total that disagrees with the history it stands for. Always empty; a
-- row here is a bug, and the test suite reads it after everything it does.
CREATE VIEW public.stock_balance_drift AS
 SELECT coalesce(b.shop_id, e.shop_id) AS shop_id,
        coalesce(b.product_id, e.product_id) AS product_id,
        coalesce(b.variant_id, e.variant_id) AS variant_id,
        coalesce(b.on_hand, 0)::numeric AS balance,
        coalesce(e.on_hand, 0)::numeric AS history
   FROM public.stock_balances b
   FULL JOIN (SELECT shop_id, product_id, variant_id, sum(amount) AS on_hand
                FROM public.stock_effects
               GROUP BY shop_id, product_id, variant_id) e
     ON b.shop_id = e.shop_id AND b.product_id = e.product_id
    AND coalesce(b.variant_id, 0) = coalesce(e.variant_id, 0)
  WHERE coalesce(b.on_hand, 0) <> coalesce(e.on_hand, 0);
--> statement-breakpoint
-- The baseline's default privileges grant the application INSERT and UPDATE
-- on every new table; a total is the database's to keep, never the app's.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.stock_balances FROM statcat_app;--> statement-breakpoint
REVOKE ALL ON SEQUENCE public.stock_balances_id_seq FROM statcat_app;--> statement-breakpoint
GRANT SELECT ON TABLE public.stock_balances TO statcat_app;--> statement-breakpoint
GRANT SELECT ON TABLE public.stock_balance_drift TO statcat_app;
