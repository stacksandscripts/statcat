-- Fixes from the review before the first release.
--
--   * Two sales of one product saved at the same moment each waited on the
--     other and one was refused as a deadlock. A sale's foreign key takes a
--     key-share lock on its product, and line_follows_variant a share lock;
--     enforce_product_stock then asked for FOR UPDATE, which neither holder
--     could be given while the other held its share. The product and variant
--     locks are now FOR NO KEY UPDATE, which a foreign key's lock does not
--     block, and a line with no variant takes it before the row is written,
--     so lines of one product queue.
--   * A transfer into a shop's closed period was let through for an
--     administrator or the owner. Closed periods hold for everyone
--     (migration 0003); the receiving shop's now do too.
--   * A product's first variant waits until no shop has stock of it (SC044).
--     It compared the install's total, which is nothing when one shop is
--     above zero and another as far below.

CREATE OR REPLACE FUNCTION public.enforce_product_variant() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.product_id IS DISTINCT FROM OLD.product_id THEN
      RAISE EXCEPTION 'Variant % belongs to product %; it cannot move.', NEW.id, OLD.product_id
        USING ERRCODE = 'SC044';
    END IF;
    RETURN NEW;
  END IF;
  -- Held to the end of the transaction, so a sale of the product without a
  -- variant cannot slip in between this check and the variant.
  PERFORM 1 FROM products WHERE id = NEW.product_id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM product_variants WHERE product_id = NEW.product_id)
     AND EXISTS (SELECT 1 FROM shop_stock
                  WHERE product_id = NEW.product_id AND on_hand <> 0) THEN
    RAISE EXCEPTION 'Product % has stock on hand; count it down to nothing before adding its first variant.',
      NEW.product_id
      USING ERRCODE = 'SC044';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.line_follows_variant() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  is_sale boolean := TG_TABLE_NAME <> 'stock_movements';
  variant_label text;
  variant_active boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
     AND NEW.variant_id IS NOT DISTINCT FROM OLD.variant_id THEN
    RETURN NEW;
  END IF;
  IF NEW.variant_id IS NULL THEN
    -- The lock enforce_product_variant takes, so the two cannot cross; and
    -- the one enforce_product_stock takes after the row is written, so two
    -- lines of one product queue here instead of each waiting on the other.
    PERFORM 1 FROM products WHERE id = NEW.product_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM product_variants WHERE product_id = NEW.product_id) THEN
      RAISE EXCEPTION 'Product % comes in variants; choose which one.', NEW.product_id
        USING ERRCODE = 'SC043';
    END IF;
    IF is_sale THEN
      NEW.variant_label := NULL;
    END IF;
    RETURN NEW;
  END IF;
  SELECT label, is_active INTO variant_label, variant_active
    FROM product_variants WHERE id = NEW.variant_id AND product_id = NEW.product_id;
  -- A variant of another product is left to the foreign key to refuse.
  IF variant_active IS FALSE THEN
    RAISE EXCEPTION 'Variant % is retired; nothing new can be recorded against it.', NEW.variant_id
      USING ERRCODE = 'SC043';
  END IF;
  IF is_sale THEN
    NEW.variant_label := variant_label;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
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
    PERFORM 1 FROM products WHERE id = r.product FOR NO KEY UPDATE;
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
    PERFORM 1 FROM product_variants WHERE id = r.variant FOR NO KEY UPDATE;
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
CREATE OR REPLACE FUNCTION public.enforce_stock_transfer() RETURNS trigger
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
  -- As enforce_closed_period: a change to nothing but the bookkeeping
  -- columns is no change to the period's figures.
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - ARRAY['version', 'updated_at', 'updated_by'])
       = (to_jsonb(OLD) - ARRAY['version', 'updated_at', 'updated_by']) THEN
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
