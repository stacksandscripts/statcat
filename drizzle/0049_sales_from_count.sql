-- Sales from a count (a club's close of the night, 2026-12-19; for any shop
-- that counts what is left rather than ringing up each sale).
--
-- The shelf is counted at the end of the day, and what is gone since the
-- books was sold, given away or damaged. The app writes those entries, then
-- the count, in one transaction:
--
--   stocktakes.kind          'count' (a stocktake: a difference is adjusted
--                            with the reason "Recounted") or 'sales' (sales
--                            from a count).
--   bulk_sales.stocktake_id  a product sale written by sales from a count:
--                            sold at its price, or given away at no price.
--   stock_movements          what was damaged: an adjustment with the reason
--                            'damaged', linked to the count by stocktake_id.
--   stocktake_lines.sold_amount, given_amount, damaged_amount
--                            what the line's sales and adjustments add up
--                            to, in the product's base unit.
--
--   SC092  Sales from a count agree with the count: its sales and damaged
--          stock are the count's shop and day, written before the line for
--          their product, and never moved to another count; the line's sold,
--          given and damaged amounts are what they add up to; and after
--          them the books hold exactly what was counted, so a count recorded
--          as sales never writes a "Recounted" adjustment. A stocktake has
--          none of them.
--
-- Everything else about a sale holds as before: its stock (SC019), its
-- closed period, its shop. A sale from a count is corrected or voided like
-- any other, and the count keeps what it recorded.

ALTER TABLE "bulk_sales" ADD COLUMN "stocktake_id" bigint;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD COLUMN "sold_amount" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD COLUMN "given_amount" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD COLUMN "damaged_amount" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "kind" text DEFAULT 'count' NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_sales_stocktake_idx" ON "bulk_sales" USING btree ("stocktake_id");--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_stocktake_off_invoice" CHECK ("bulk_sales"."stocktake_id" is null or "bulk_sales"."invoice_id" is null);--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_gone" CHECK ("stocktake_lines"."sold_amount" >= 0 and "stocktake_lines"."given_amount" >= 0 and "stocktake_lines"."damaged_amount" >= 0);--> statement-breakpoint
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_kind" CHECK ("stocktakes"."kind" in ('count', 'sales'));
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_stocktake";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stocktake" CHECK ("stock_movements"."stocktake_id" is null or "stock_movements"."reason" in ('count', 'damaged'));
--> statement-breakpoint
-- Which count an entry belongs to, checked as it is written.
CREATE FUNCTION public.check_count_entry(
    p_stocktake bigint, p_shop bigint, p_date date, p_product bigint, p_variant bigint)
    RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  head record;
BEGIN
  SELECT shop_id, business_date, kind INTO head FROM stocktakes WHERE id = p_stocktake;
  IF NOT FOUND OR head.kind <> 'sales' THEN
    RAISE EXCEPTION 'Only sales from a count write entries with it.' USING ERRCODE = 'SC092';
  END IF;
  IF head.shop_id <> p_shop OR head.business_date <> p_date THEN
    RAISE EXCEPTION 'An entry from a count is in the count''s shop, on its day.'
      USING ERRCODE = 'SC092';
  END IF;
  IF EXISTS (SELECT 1 FROM stocktake_lines
              WHERE stocktake_id = p_stocktake AND product_id = p_product
                AND variant_id IS NOT DISTINCT FROM p_variant) THEN
    RAISE EXCEPTION 'That product is already counted; its entries are written before its line.'
      USING ERRCODE = 'SC092';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_count_sale() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.stocktake_id IS DISTINCT FROM OLD.stocktake_id THEN
      RAISE EXCEPTION 'Which count a sale came from is fixed.' USING ERRCODE = 'SC092';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.stocktake_id IS NOT NULL THEN
    PERFORM check_count_entry(NEW.stocktake_id, NEW.shop_id, NEW.business_date,
                              NEW.product_id, NEW.variant_id);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bulk_sales_count BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_count_sale();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_adjustment_reason() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'adjustment' AND NEW.reason IS NULL THEN
      RAISE EXCEPTION 'Say why the count changed.' USING ERRCODE = 'SC067';
    END IF;
    IF NEW.stocktake_id IS NOT NULL THEN
      IF NEW.reason = 'damaged' THEN
        -- Damaged stock found by sales from a count (migration 0049).
        PERFORM check_count_entry(NEW.stocktake_id, NEW.shop_id, NEW.business_date,
                                  NEW.product_id, NEW.variant_id);
        IF NEW.amount >= 0 THEN
          RAISE EXCEPTION 'Damaged stock takes stock away.' USING ERRCODE = 'SC092';
        END IF;
      -- A stocktake's adjustment is written with its line, never on its own.
      ELSIF pg_trigger_depth() = 1 THEN
        RAISE EXCEPTION 'A stocktake''s adjustment is written with the stocktake.'
          USING ERRCODE = 'SC068';
      END IF;
    END IF;
  ELSE
    IF NEW.stocktake_id IS DISTINCT FROM OLD.stocktake_id THEN
      RAISE EXCEPTION 'Which stocktake an adjustment settled is fixed.' USING ERRCODE = 'SC068';
    END IF;
    IF OLD.reason IS NOT NULL AND NEW.reason IS NULL THEN
      RAISE EXCEPTION 'Say why the count changed.' USING ERRCODE = 'SC067';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- A counted line: what the books expect now, under the product's lock (the
-- lock a sale takes, FOR NO KEY UPDATE, migration 0011). A stocktake writes
-- the adjustment that brings the books to the count; sales from a count have
-- written their entries already, which must bring them there (SC092).
CREATE OR REPLACE FUNCTION public.count_stocktake_line() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  head record;
  sold numeric;
  given numeric;
  damaged numeric;
BEGIN
  SELECT shop_id, business_date, notes, created_by, kind INTO head
    FROM stocktakes WHERE id = NEW.stocktake_id;
  PERFORM 1 FROM products WHERE id = NEW.product_id FOR NO KEY UPDATE;
  IF NEW.variant_id IS NOT NULL THEN
    PERFORM 1 FROM product_variants WHERE id = NEW.variant_id FOR NO KEY UPDATE;
  END IF;
  NEW.expected_amount := coalesce((
    SELECT sum(amount) FROM dated_stock_effects
     WHERE shop_id = head.shop_id AND product_id = NEW.product_id
       AND (NEW.variant_id IS NULL OR variant_id = NEW.variant_id)
       AND business_date <= head.business_date), 0);
  NEW.movement_id := NULL;

  IF head.kind = 'sales' THEN
    SELECT coalesce(sum(size_amount * quantity) FILTER (WHERE unit_price_cents > 0), 0),
           coalesce(sum(size_amount * quantity) FILTER (WHERE unit_price_cents = 0), 0)
      INTO sold, given
      FROM bulk_sales
     WHERE stocktake_id = NEW.stocktake_id AND product_id = NEW.product_id
       AND variant_id IS NOT DISTINCT FROM NEW.variant_id AND voided_at IS NULL;
    SELECT coalesce(-sum(amount), 0) INTO damaged
      FROM stock_movements
     WHERE stocktake_id = NEW.stocktake_id AND product_id = NEW.product_id
       AND variant_id IS NOT DISTINCT FROM NEW.variant_id AND voided_at IS NULL;
    IF NEW.sold_amount <> sold OR NEW.given_amount <> given OR NEW.damaged_amount <> damaged THEN
      RAISE EXCEPTION 'The count of product % says % sold, % given and % damaged; its entries say %, % and %.',
        NEW.product_id, NEW.sold_amount, NEW.given_amount, NEW.damaged_amount, sold, given, damaged
        USING ERRCODE = 'SC092';
    END IF;
    IF NEW.counted_amount <> NEW.expected_amount THEN
      RAISE EXCEPTION 'After its sales the books hold % of product %, not the % counted.',
        NEW.expected_amount, NEW.product_id, NEW.counted_amount
        USING ERRCODE = 'SC092';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.sold_amount <> 0 OR NEW.given_amount <> 0 OR NEW.damaged_amount <> 0 THEN
    RAISE EXCEPTION 'A stocktake records no sales; record sales from a count instead.'
      USING ERRCODE = 'SC092';
  END IF;
  IF NEW.counted_amount <> NEW.expected_amount THEN
    INSERT INTO stock_movements
      (shop_id, business_date, product_id, variant_id, kind, amount, reason, stocktake_id,
       notes, created_by, updated_by)
    VALUES (head.shop_id, head.business_date, NEW.product_id, NEW.variant_id, 'adjustment',
            NEW.counted_amount - NEW.expected_amount, 'count', NEW.stocktake_id,
            coalesce(nullif(btrim(head.notes), ''), 'Stocktake'),
            head.created_by, head.created_by)
    RETURNING id INTO NEW.movement_id;
  END IF;
  RETURN NEW;
END;
$$;
