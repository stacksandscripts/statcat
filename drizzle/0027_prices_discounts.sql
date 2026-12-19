-- Saved selling prices and discounts (the owner, 2026-12-06).
--
--   product_prices   a product's selling price for each of its type's sizes,
--                    and for goods sold by actual weight, per unit of the
--                    type's measure unit (size_id null). One price for every
--                    shop. A sale form starts with it; what a sale charges
--                    stays the sale's own. Cleared to null, never deleted.
--                    Set by an administrator or the owner (SC061).
--   bulk_sales,      discount_cents, taken off the line, and discount_percent
--   deferred_sales   when it was given as a percent: the database then works
--                    the cents out from quantity times unit price, rounded
--                    half up, on every insert and correction, so the two
--                    never disagree. The line's total and its tax are after
--                    the discount. A credit line keeps something owed.
--
-- Every existing line has no discount, so no figure moves.

CREATE TABLE "product_prices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_prices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"product_id" bigint NOT NULL,
	"size_id" bigint,
	"price_cents" bigint,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "product_prices_non_negative" CHECK ("product_prices"."price_cents" is null or "product_prices"."price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "discount_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "discount_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "discount_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "discount_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- PostgreSQL cannot change a generated column's expression in place before
-- version 17, and the test machines may run 16, so the totals are dropped and
-- added again, with the one view built on them.
DROP VIEW public.deferred_payment_revenue;--> statement-breakpoint
ALTER TABLE "bulk_sales" DROP COLUMN "line_total_cents";--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "line_total_cents" bigint GENERATED ALWAYS AS (quantity * unit_price_cents - discount_cents) STORED;--> statement-breakpoint
ALTER TABLE "bulk_sales" DROP COLUMN "tax_cents";--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "tax_cents" bigint GENERATED ALWAYS AS (round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / 100)::bigint) STORED;--> statement-breakpoint
ALTER TABLE "deferred_sales" DROP COLUMN "total_cents";--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "total_cents" bigint GENERATED ALWAYS AS (quantity * unit_price_cents - discount_cents) STORED;--> statement-breakpoint
ALTER TABLE "deferred_sales" DROP COLUMN "tax_cents";--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "tax_cents" bigint GENERATED ALWAYS AS (round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / 100)::bigint) STORED;--> statement-breakpoint
-- As migration 0016 made it.
CREATE VIEW public.deferred_payment_revenue AS
 SELECT shop_id,
    business_date,
    deferred_sale_id,
    payment_id,
    (amount_cents - tax_cents)::bigint AS amount_cents,
    tax_cents
   FROM ( SELECT p.shop_id,
            p.business_date,
            p.deferred_sale_id,
            p.payment_id,
            p.amount_cents,
            (floor((p.paid_to_date * s.tax_cents)::numeric / (s.total_cents + s.tax_cents))
             - floor(((p.paid_to_date - p.amount_cents) * s.tax_cents)::numeric
                     / (s.total_cents + s.tax_cents)))::bigint AS tax_cents
           FROM ( SELECT r.shop_id,
                    r.business_date,
                    r.deferred_sale_id,
                    r.id AS payment_id,
                    r.amount_cents,
                    sum(r.amount_cents) OVER (PARTITION BY r.deferred_sale_id
                                              ORDER BY r.business_date, r.id) AS paid_to_date
                   FROM public.deferred_payments r
                  WHERE r.voided_at IS NULL) p
             JOIN public.deferred_sales s ON s.id = p.deferred_sale_id) split;
--> statement-breakpoint
GRANT SELECT ON TABLE public.deferred_payment_revenue TO statcat_app;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_size_id_product_sizes_id_fk" FOREIGN KEY ("size_id") REFERENCES "public"."product_sizes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_prices_size_uq" ON "product_prices" USING btree ("product_id","size_id") WHERE "product_prices"."size_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "product_prices_weight_uq" ON "product_prices" USING btree ("product_id") WHERE "product_prices"."size_id" is null;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_discount" CHECK ("bulk_sales"."discount_cents" >= 0 and "bulk_sales"."discount_cents" <= "bulk_sales"."quantity" * "bulk_sales"."unit_price_cents" and ("bulk_sales"."discount_percent" is null or ("bulk_sales"."discount_percent" > 0 and "bulk_sales"."discount_percent" <= 100)));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_discount" CHECK ("deferred_sales"."discount_cents" >= 0 and "deferred_sales"."discount_cents" < "deferred_sales"."quantity" * "deferred_sales"."unit_price_cents" and ("deferred_sales"."discount_percent" is null or ("deferred_sales"."discount_percent" > 0 and "deferred_sales"."discount_percent" < 100)));
--> statement-breakpoint
-- A percent discount is worked out here, after the line's price is known
-- (goods sold by weight are priced by sale_follows_product, which runs first:
-- triggers of one timing fire in name order).
CREATE FUNCTION public.price_line_discount() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.discount_percent IS NOT NULL THEN
    NEW.discount_cents := round(NEW.quantity::numeric * NEW.unit_price_cents
                                * NEW.discount_percent / 100)::bigint;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bulk_sales_zz_discount BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.price_line_discount();--> statement-breakpoint
CREATE TRIGGER deferred_sales_zz_discount BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.price_line_discount();--> statement-breakpoint
-- What a credit sale is owed is after its discount.
CREATE OR REPLACE FUNCTION public.enforce_deferred_sale_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  paid bigint;
  owed bigint;
BEGIN
  SELECT coalesce(sum(amount_cents), 0) INTO paid
  FROM deferred_payments
  WHERE deferred_sale_id = NEW.id AND voided_at IS NULL;

  IF paid = 0 THEN
    RETURN NEW;
  END IF;

  -- Voiding says the sale never happened; the payments against it would then be
  -- revenue with no source. Void those first, or write the debt off.
  IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
    RAISE EXCEPTION
      'Deferred sale % has % in payments against it; void those first or write the debt off.',
      NEW.id, paid
      USING ERRCODE = 'SC004';
  END IF;

  owed := NEW.quantity * NEW.unit_price_cents - NEW.discount_cents
          + round((NEW.quantity::numeric * NEW.unit_price_cents - NEW.discount_cents)
                  * NEW.tax_percent / 100)::bigint;
  -- A repricing that contradicts money already received.
  IF owed < paid THEN
    RAISE EXCEPTION
      'Deferred sale % cannot total % when % has already been paid against it.',
      NEW.id, owed, paid
      USING ERRCODE = 'SC006';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC037: a written-off credit sale is fixed, its discount with the rest.
DROP TRIGGER deferred_sales_write_off_final ON public.deferred_sales;--> statement-breakpoint
CREATE TRIGGER deferred_sales_write_off_final BEFORE UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_write_off_final('business_date', 'product_id', 'size_id', 'size_amount', 'quantity', 'unit_price_cents', 'price_unit', 'price_per_unit_cents', 'discount_cents', 'discount_percent');--> statement-breakpoint
-- SC061: saved prices are an administrator's or the owner's. A price is for
-- one of the product's type's sizes (SC020), or per unit of weight for a
-- weight type only (SC041), and stays with the product and size it was
-- saved for.
CREATE FUNCTION public.enforce_product_price() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  product_type bigint;
  product_kind text;
  size_type bigint;
BEGIN
  IF current_user = 'statcat_app' AND current_actor_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only an administrator or the owner sets selling prices.'
      USING ERRCODE = 'SC061';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.product_id IS DISTINCT FROM OLD.product_id
                           OR NEW.size_id IS DISTINCT FROM OLD.size_id) THEN
    RAISE EXCEPTION 'A saved price stays with its product and size.'
      USING ERRCODE = 'SC036';
  END IF;
  SELECT p.product_type_id, t.unit_kind INTO product_type, product_kind
    FROM products p JOIN product_types t ON t.id = p.product_type_id
   WHERE p.id = NEW.product_id;
  IF NEW.size_id IS NULL THEN
    IF product_kind IS DISTINCT FROM 'weight' THEN
      RAISE EXCEPTION 'Product % is sold by count, not by weight.', NEW.product_id
        USING ERRCODE = 'SC041';
    END IF;
  ELSE
    SELECT product_type_id INTO size_type FROM product_sizes WHERE id = NEW.size_id;
    IF size_type IS DISTINCT FROM product_type THEN
      RAISE EXCEPTION 'Size % is not a size of product %''s type.', NEW.size_id, NEW.product_id
        USING ERRCODE = 'SC020';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_prices_rules BEFORE INSERT OR UPDATE ON public.product_prices FOR EACH ROW EXECUTE FUNCTION public.enforce_product_price();--> statement-breakpoint
CREATE TRIGGER product_prices_audit AFTER INSERT OR DELETE OR UPDATE ON public.product_prices FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER product_prices_initial_version BEFORE INSERT ON public.product_prices FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER product_prices_no_delete BEFORE DELETE ON public.product_prices FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER product_prices_version BEFORE UPDATE ON public.product_prices FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.product_prices TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.product_prices_id_seq TO statcat_app;
