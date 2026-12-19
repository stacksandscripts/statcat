-- Stock per shop (any-shop item 7). Every install keeps each shop's stock
-- apart: what a shop received, counted and sold is that shop's, and stock
-- moves between shops by a transfer, one stock entry that leaves its shop
-- and arrives in to_shop_id. Existing stock stays with the shop that
-- received it; nothing is moved or invented by this migration. A shop that
-- sold stock another shop received shows less than nothing until stock is
-- moved to it or it is recounted, and takes no further sale of it until then.
--
--   SC019  now per shop, and per variant in a shop: nothing may take a
--          shop's stock of a product, or of one variant, below zero.
--   SC036  a stock entry keeps its kind and, for a transfer, where it went.
--   SC001  a transfer is checked against the receiving shop's closed periods
--          too; SC027, a retired shop receives none.
--
-- A product's total across shops, product_on_hand, leaves transfers out:
-- they move stock, they do not add any.

ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_amount";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "to_shop_id" bigint;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_to_shop_id_shops_id_fk" FOREIGN KEY ("to_shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_movements_to_shop_idx" ON "stock_movements" USING btree ("to_shop_id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_transfer_shop" CHECK (("stock_movements"."kind" = 'transfer') = ("stock_movements"."to_shop_id" is not null) and "stock_movements"."to_shop_id" is distinct from "stock_movements"."shop_id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind" CHECK ("stock_movements"."kind" in ('receipt', 'adjustment', 'transfer'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_amount" CHECK (("stock_movements"."kind" in ('receipt', 'transfer') and "stock_movements"."amount" > 0) or ("stock_movements"."kind" = 'adjustment' and "stock_movements"."amount" <> 0));
--> statement-breakpoint
-- What each row does to each shop's stock of each product and variant.
CREATE VIEW public.stock_effects AS
 SELECT shop_id, product_id, variant_id,
        CASE WHEN kind = 'transfer' THEN -amount ELSE amount END AS amount
   FROM public.stock_movements WHERE voided_at IS NULL
 UNION ALL
 SELECT to_shop_id, product_id, variant_id, amount
   FROM public.stock_movements WHERE kind = 'transfer' AND voided_at IS NULL
 UNION ALL
 SELECT shop_id, product_id, variant_id, -(size_amount * quantity)
   FROM public.bulk_sales WHERE voided_at IS NULL
 UNION ALL
 SELECT shop_id, product_id, variant_id, -(size_amount * quantity)
   FROM public.deferred_sales WHERE voided_at IS NULL;
--> statement-breakpoint
-- Each shop's stock of each product and variant (variant null: a product
-- sold as one thing). A shop's stock of a product is the sum of its rows.
CREATE VIEW public.shop_stock AS
 SELECT shop_id, product_id, variant_id, sum(amount) AS on_hand
   FROM public.stock_effects
  GROUP BY shop_id, product_id, variant_id;
--> statement-breakpoint
-- One shop's stock of a product, or of one of its variants.
CREATE FUNCTION public.shop_on_hand(shop bigint, product bigint, variant bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(amount), 0) FROM stock_effects
   WHERE shop_id = shop AND product_id = product
     AND (variant IS NULL OR variant_id = variant);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.product_on_hand(product bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce((SELECT sum(amount) FROM stock_movements
                    WHERE product_id = product AND kind <> 'transfer' AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM bulk_sales
                    WHERE product_id = product AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM deferred_sales
                    WHERE product_id = product AND voided_at IS NULL), 0);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.variant_on_hand(variant bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce((SELECT sum(amount) FROM stock_movements
                    WHERE variant_id = variant AND kind <> 'transfer' AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM bulk_sales
                    WHERE variant_id = variant AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM deferred_sales
                    WHERE variant_id = variant AND voided_at IS NULL), 0);
$$;
--> statement-breakpoint
-- SC019, per shop: a row that takes stock from a shop is refused if that
-- shop would have less than nothing of the product, or of the variant. Only
-- what this row takes away is checked, so a shop already below zero can
-- still receive, be recounted, or have stock moved to it.
CREATE OR REPLACE FUNCTION public.enforce_product_stock() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  is_movement boolean := TG_TABLE_NAME = 'stock_movements';
  shops bigint[] := '{}';
  products bigint[] := '{}';
  variants bigint[] := '{}';
  deltas numeric[] := '{}';
  r record;
  on_hand numeric;
BEGIN
  -- Separate statements, not one CASE: each table has only its own columns,
  -- and PL/pgSQL resolves a field only in a branch it runs.
  IF NEW.voided_at IS NULL THEN
    IF is_movement THEN
      IF NEW.kind = 'transfer' THEN
        shops := shops || ARRAY[NEW.shop_id, NEW.to_shop_id];
        products := products || ARRAY[NEW.product_id, NEW.product_id];
        variants := variants || ARRAY[NEW.variant_id, NEW.variant_id];
        deltas := deltas || ARRAY[-NEW.amount, NEW.amount];
      ELSE
        shops := array_append(shops, NEW.shop_id);
        products := array_append(products, NEW.product_id);
        variants := array_append(variants, NEW.variant_id);
        deltas := array_append(deltas, NEW.amount);
      END IF;
    ELSE
      shops := array_append(shops, NEW.shop_id);
      products := array_append(products, NEW.product_id);
      variants := array_append(variants, NEW.variant_id);
      deltas := array_append(deltas, -(NEW.size_amount * NEW.quantity));
    END IF;
  END IF;
  -- What the row did before an update is undone.
  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NULL THEN
    IF is_movement THEN
      IF OLD.kind = 'transfer' THEN
        shops := shops || ARRAY[OLD.shop_id, OLD.to_shop_id];
        products := products || ARRAY[OLD.product_id, OLD.product_id];
        variants := variants || ARRAY[OLD.variant_id, OLD.variant_id];
        deltas := deltas || ARRAY[OLD.amount, -OLD.amount];
      ELSE
        shops := array_append(shops, OLD.shop_id);
        products := array_append(products, OLD.product_id);
        variants := array_append(variants, OLD.variant_id);
        deltas := array_append(deltas, -OLD.amount);
      END IF;
    ELSE
      shops := array_append(shops, OLD.shop_id);
      products := array_append(products, OLD.product_id);
      variants := array_append(variants, OLD.variant_id);
      deltas := array_append(deltas, OLD.size_amount * OLD.quantity);
    END IF;
  END IF;

  FOR r IN
    SELECT t.shop, t.product FROM unnest(shops, products, deltas) AS t(shop, product, delta)
     GROUP BY t.shop, t.product HAVING sum(t.delta) < 0
     ORDER BY t.product, t.shop
  LOOP
    PERFORM 1 FROM products WHERE id = r.product FOR UPDATE;
    on_hand := shop_on_hand(r.shop, r.product, NULL);
    IF on_hand < 0 THEN
      RAISE EXCEPTION 'Product % would have % in stock at shop %.', r.product, on_hand, r.shop
        USING ERRCODE = 'SC019';
    END IF;
  END LOOP;

  FOR r IN
    SELECT t.shop, t.product, t.variant
      FROM unnest(shops, products, variants, deltas) AS t(shop, product, variant, delta)
     WHERE t.variant IS NOT NULL
     GROUP BY t.shop, t.product, t.variant HAVING sum(t.delta) < 0
     ORDER BY t.variant, t.shop
  LOOP
    PERFORM 1 FROM product_variants WHERE id = r.variant FOR UPDATE;
    on_hand := shop_on_hand(r.shop, r.product, r.variant);
    IF on_hand < 0 THEN
      RAISE EXCEPTION 'Variant % would have % in stock at shop %.', r.variant, on_hand, r.shop
        USING ERRCODE = 'SC019';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A transfer reaches into the receiving shop's books too: that shop must be
-- trading (SC027), and its closed periods hold as the sending shop's do
-- (SC001; an administrator or the owner may still edit, as everywhere).
CREATE FUNCTION public.enforce_stock_transfer() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  retired timestamptz;
  blocking_period bigint;
BEGIN
  IF NEW.kind <> 'transfer' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT retired_at INTO retired FROM shops WHERE id = NEW.to_shop_id FOR SHARE;
    IF retired IS NOT NULL THEN
      RAISE EXCEPTION 'Shop % is retired, so it receives no stock.', NEW.to_shop_id
        USING ERRCODE = 'SC027';
    END IF;
  END IF;
  IF current_actor_role() IN ('admin', 'owner') THEN
    RETURN NEW;
  END IF;
  SELECT id INTO blocking_period FROM closed_periods
   WHERE shop_id = NEW.to_shop_id AND reopened_at IS NULL
     AND (NEW.business_date BETWEEN period_start AND period_end
          OR (TG_OP = 'UPDATE' AND OLD.business_date BETWEEN period_start AND period_end))
   LIMIT 1;
  IF blocking_period IS NOT NULL THEN
    RAISE EXCEPTION
      'Business date % is in a closed accounting period (id %) of the receiving shop.',
      NEW.business_date, blocking_period
      USING ERRCODE = 'SC001';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER stock_movements_transfer BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_stock_transfer();--> statement-breakpoint
CREATE TRIGGER stock_movements_kind_fixed BEFORE UPDATE OF kind, to_shop_id ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('kind', 'to_shop_id');--> statement-breakpoint
GRANT SELECT ON TABLE public.stock_effects TO statcat_app;--> statement-breakpoint
GRANT SELECT ON TABLE public.shop_stock TO statcat_app;
