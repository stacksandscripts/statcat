-- Stocktakes and adjustment reasons (the owner, 2026-12-06).
--
--   reason           why an adjustment changed the count: 'count' (a
--                    stocktake), 'damaged', 'expired', 'stolen', 'own_use',
--                    'found', 'correction' or 'other', so losses add up by
--                    cause. Required on every new adjustment (SC067); older
--                    adjustments keep none.
--   stocktakes       the shelf counted in one shop on one day. Each line
--                    keeps what the books expected when it was saved (worked
--                    out here, under the product's lock, so a sale cannot
--                    slip between) and what was counted; a difference is
--                    settled by an adjustment with the reason 'count',
--                    written with the line. A stocktake and its lines are
--                    fixed (SC068): a wrong count is put right by correcting
--                    or voiding its adjustment, like any other.
--
--   SC067  An adjustment says why the count changed.
--   SC068  A stocktake, its lines, and which stocktake an adjustment
--          settled, are fixed once written.

CREATE TABLE "stocktake_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stocktake_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stocktake_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"variant_id" bigint,
	"expected_amount" numeric(14, 3) NOT NULL,
	"counted_amount" numeric(14, 3) NOT NULL,
	"movement_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "stocktake_lines_counted" CHECK ("stocktake_lines"."counted_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stocktakes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stocktakes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "stocktake_id" bigint;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_movement_id_stock_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_variant_fk" FOREIGN KEY ("variant_id","product_id") REFERENCES "public"."product_variants"("id","product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stocktake_lines_product_uq" ON "stocktake_lines" USING btree ("stocktake_id","product_id",coalesce("variant_id", 0));--> statement-breakpoint
CREATE INDEX "stocktake_lines_product_idx" ON "stocktake_lines" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "stocktakes_shop_date_idx" ON "stocktakes" USING btree ("shop_id","business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "stocktakes_idempotency_uq" ON "stocktakes" USING btree ("idempotency_key") WHERE "stocktakes"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_movements_stocktake_idx" ON "stock_movements" USING btree ("stocktake_id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reason" CHECK ("stock_movements"."reason" is null or ("stock_movements"."kind" = 'adjustment' and "stock_movements"."reason" in ('count', 'damaged', 'expired', 'stolen', 'own_use', 'found', 'correction', 'other')));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stocktake" CHECK ("stock_movements"."stocktake_id" is null or "stock_movements"."reason" = 'count');
--> statement-breakpoint
CREATE FUNCTION public.enforce_adjustment_reason() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'adjustment' AND NEW.reason IS NULL THEN
      RAISE EXCEPTION 'Say why the count changed.' USING ERRCODE = 'SC067';
    END IF;
    -- A stocktake's adjustment is written with its line, never on its own.
    IF NEW.stocktake_id IS NOT NULL AND pg_trigger_depth() = 1 THEN
      RAISE EXCEPTION 'A stocktake''s adjustment is written with the stocktake.'
        USING ERRCODE = 'SC068';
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
CREATE FUNCTION public.stocktake_fixed() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  RAISE EXCEPTION 'A stocktake is fixed once saved; correct or void its adjustments instead.'
    USING ERRCODE = 'SC068';
END;
$$;
--> statement-breakpoint
-- A counted line: what the books expect now, under the product's lock (the
-- lock a sale takes, FOR NO KEY UPDATE, migration 0011), and the adjustment
-- that brings the books to the count.
CREATE FUNCTION public.count_stocktake_line() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  head record;
BEGIN
  SELECT shop_id, business_date, notes, created_by INTO head
    FROM stocktakes WHERE id = NEW.stocktake_id;
  PERFORM 1 FROM products WHERE id = NEW.product_id FOR NO KEY UPDATE;
  IF NEW.variant_id IS NOT NULL THEN
    PERFORM 1 FROM product_variants WHERE id = NEW.variant_id FOR NO KEY UPDATE;
  END IF;
  NEW.expected_amount := shop_on_hand(head.shop_id, NEW.product_id, NEW.variant_id);
  NEW.movement_id := NULL;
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
--> statement-breakpoint
CREATE TRIGGER stock_movements_reason BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_adjustment_reason();--> statement-breakpoint
CREATE TRIGGER stocktakes_audit AFTER INSERT OR DELETE OR UPDATE ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER stocktakes_closed_period BEFORE INSERT OR UPDATE ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();--> statement-breakpoint
CREATE TRIGGER stocktakes_initial_version BEFORE INSERT ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER stocktakes_no_delete BEFORE DELETE ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER stocktakes_fixed BEFORE UPDATE ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.stocktake_fixed();--> statement-breakpoint
CREATE TRIGGER stocktakes_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER stocktakes_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();--> statement-breakpoint
CREATE TRIGGER stocktakes_shop_access BEFORE INSERT OR UPDATE ON public.stocktakes FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER stocktake_lines_count BEFORE INSERT ON public.stocktake_lines FOR EACH ROW EXECUTE FUNCTION public.count_stocktake_line();--> statement-breakpoint
CREATE TRIGGER stocktake_lines_fixed BEFORE UPDATE ON public.stocktake_lines FOR EACH ROW EXECUTE FUNCTION public.stocktake_fixed();--> statement-breakpoint
CREATE TRIGGER stocktake_lines_audit AFTER INSERT OR DELETE OR UPDATE ON public.stocktake_lines FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER stocktake_lines_no_delete BEFORE DELETE ON public.stocktake_lines FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.stocktakes TO statcat_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.stocktake_lines TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.stocktakes_id_seq TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.stocktake_lines_id_seq TO statcat_app;
