-- Variants.
--
-- A clothing shop sells one shirt in several sizes and colours, and counts
-- each on its own: four medium red, none large blue. A variant is one of
-- those ("M / Red"), a row of its product with stock of its own.
--
--   * A product with no variants is as before.
--   * A product with variants is received, counted and sold by variant: a
--     new stock movement or sale of it must name one, of that product (the
--     (variant_id, product_id) foreign keys) and not retired (SC043).
--   * Each variant's stock is worked out as the product's is and never goes
--     below zero (SC019); the product's own stock is the sum of its variants'.
--   * The first variant can be added only while the product has nothing on
--     hand, so no stock is left belonging to no variant; a variant keeps its
--     product (SC044). Variants are retired, never deleted.
--   * A sale copies its variant's label, as it copies its size's, so a
--     variant renamed later leaves past sales as they were.

CREATE TABLE "product_variants" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_variants_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"product_id" bigint NOT NULL,
	"label" text NOT NULL,
	"normalized_key" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "product_variants_label" CHECK (length(btrim("product_variants"."label")) between 1 and 60 and "product_variants"."label" = btrim("product_variants"."label"))
);
--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "variant_id" bigint;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "variant_label" text;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "variant_id" bigint;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "variant_label" text;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "variant_id" bigint;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_product_key_uq" ON "product_variants" USING btree ("product_id","normalized_key");--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_id_product_uq" ON "product_variants" USING btree ("id","product_id");--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_variant_fk" FOREIGN KEY ("variant_id","product_id") REFERENCES "public"."product_variants"("id","product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_variant_fk" FOREIGN KEY ("variant_id","product_id") REFERENCES "public"."product_variants"("id","product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_fk" FOREIGN KEY ("variant_id","product_id") REFERENCES "public"."product_variants"("id","product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_sales_variant_idx" ON "bulk_sales" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "deferred_sales_variant_idx" ON "deferred_sales" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "stock_movements_variant_idx" ON "stock_movements" USING btree ("variant_id");
--> statement-breakpoint
-- Stock of one variant, worked out as product_on_hand works out a product's.
CREATE FUNCTION public.variant_on_hand(variant bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce((SELECT sum(amount) FROM stock_movements
                    WHERE variant_id = variant AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM bulk_sales
                    WHERE variant_id = variant AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM deferred_sales
                    WHERE variant_id = variant AND voided_at IS NULL), 0);
$$;
--> statement-breakpoint
CREATE VIEW public.variant_stock AS
 SELECT id AS variant_id,
    product_id,
    public.variant_on_hand(id) AS on_hand
   FROM public.product_variants;
--> statement-breakpoint
-- SC044: a variant keeps its product, and a product's first variant waits
-- until it has nothing on hand.
CREATE FUNCTION public.enforce_product_variant() RETURNS trigger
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
  PERFORM 1 FROM products WHERE id = NEW.product_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM product_variants WHERE product_id = NEW.product_id)
     AND product_on_hand(NEW.product_id) <> 0 THEN
    RAISE EXCEPTION 'Product % has stock on hand; count it down to nothing before adding its first variant.',
      NEW.product_id
      USING ERRCODE = 'SC044';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_variants_rules BEFORE INSERT OR UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.enforce_product_variant();--> statement-breakpoint
CREATE TRIGGER product_variants_audit AFTER INSERT OR DELETE OR UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER product_variants_initial_version BEFORE INSERT ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER product_variants_no_delete BEFORE DELETE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER product_variants_version BEFORE UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
-- SC043: a new or moved line of a product with variants names one, and a
-- variant newly named is not retired. A line already written is left alone
-- when only its figures change. A sale copies the variant's label.
CREATE FUNCTION public.line_follows_variant() RETURNS trigger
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
    -- Shared with enforce_product_variant's lock, so the two cannot cross.
    PERFORM 1 FROM products WHERE id = NEW.product_id FOR SHARE;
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
CREATE TRIGGER stock_movements_follow_variant BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.line_follows_variant();--> statement-breakpoint
CREATE TRIGGER bulk_sales_follow_variant BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.line_follows_variant();--> statement-breakpoint
CREATE TRIGGER deferred_sales_follow_variant BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.line_follows_variant();--> statement-breakpoint
-- SC019, now per variant too: a row that takes stock from a variant is
-- refused if that variant would have less than nothing.
CREATE OR REPLACE FUNCTION public.enforce_product_stock() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  is_movement boolean := TG_TABLE_NAME = 'stock_movements';
  old_effect numeric := 0;
  new_effect numeric := 0;
  product bigint;
  variant bigint;
  on_hand numeric;
BEGIN
  -- Separate statements, not one CASE: each table has only its own columns,
  -- and PL/pgSQL resolves a field only in a branch it runs.
  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NULL THEN
    IF is_movement THEN
      old_effect := OLD.amount;
    ELSE
      old_effect := -(OLD.size_amount * OLD.quantity);
    END IF;
  END IF;
  IF NEW.voided_at IS NULL THEN
    IF is_movement THEN
      new_effect := NEW.amount;
    ELSE
      new_effect := -(NEW.size_amount * NEW.quantity);
    END IF;
  END IF;

  FOREACH product IN ARRAY ARRAY[NEW.product_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.product_id END]
  LOOP
    CONTINUE WHEN product IS NULL;
    -- Only a row that takes stock away from this product is checked.
    IF (CASE WHEN product IS NOT DISTINCT FROM NEW.product_id THEN new_effect ELSE 0 END)
       - (CASE WHEN TG_OP = 'UPDATE' AND product IS NOT DISTINCT FROM OLD.product_id
               THEN old_effect ELSE 0 END) >= 0 THEN
      CONTINUE;
    END IF;
    PERFORM 1 FROM products WHERE id = product FOR UPDATE;
    on_hand := product_on_hand(product);
    IF on_hand < 0 THEN
      RAISE EXCEPTION 'Product % would have % in stock.', product, on_hand
        USING ERRCODE = 'SC019';
    END IF;
  END LOOP;

  FOREACH variant IN ARRAY ARRAY[NEW.variant_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.variant_id END]
  LOOP
    CONTINUE WHEN variant IS NULL;
    IF (CASE WHEN variant IS NOT DISTINCT FROM NEW.variant_id THEN new_effect ELSE 0 END)
       - (CASE WHEN TG_OP = 'UPDATE' AND variant IS NOT DISTINCT FROM OLD.variant_id
               THEN old_effect ELSE 0 END) >= 0 THEN
      CONTINUE;
    END IF;
    PERFORM 1 FROM product_variants WHERE id = variant FOR UPDATE;
    on_hand := variant_on_hand(variant);
    IF on_hand < 0 THEN
      RAISE EXCEPTION 'Variant % would have % in stock.', variant, on_hand
        USING ERRCODE = 'SC019';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.product_variants TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.product_variants_id_seq TO statcat_app;--> statement-breakpoint
GRANT SELECT ON TABLE public.variant_stock TO statcat_app;
