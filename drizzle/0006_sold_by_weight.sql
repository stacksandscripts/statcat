-- Goods sold by their actual weight.
--
-- A sale was always a number of one of a type's sizes: three of the 112 g
-- size, two cases of ten kilograms. A deli, a butcher or a poultry wholesaler
-- weighs each sale instead: 1.37 kg at $8.99 a kilogram. A product sale or a
-- credit sale of a weight type can now be sold that way. Such a line has no
-- size; its weight is the amount (grams, as every amount is), its quantity is
-- one, its label is "By weight", and it keeps what the price was per and the
-- price of one of that.
--
-- Its price is the weight at that price, rounded half up to the cent (the owner,
-- 2026-12-03): 1.37 kg at $8.99 is $12.3163, recorded as $12.32. The form
-- shows the rounded total before it is saved. The database works it out
-- itself, so a line's price can never disagree with its weight; the form's
-- figure (lib/products weighedPriceCents) uses the same arithmetic.
--
--   SC041  Only a product of a weight type can be sold by weight.
--
-- Stock, cost and profit need nothing new: a line takes its amount times its
-- quantity from stock, and its cost is its amount's share of the product's.
ALTER TABLE "bulk_sales" ALTER COLUMN "size_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "size_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "price_unit" text;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "price_per_unit_cents" bigint;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "price_unit" text;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "price_per_unit_cents" bigint;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_by_weight" CHECK (("bulk_sales"."size_id" is not null and "bulk_sales"."price_unit" is null and "bulk_sales"."price_per_unit_cents" is null) or ("bulk_sales"."size_id" is null and "bulk_sales"."quantity" = 1 and "bulk_sales"."price_unit" is not null and "bulk_sales"."price_unit" in ('g', 'kg', 'oz', 'lb') and "bulk_sales"."price_per_unit_cents" is not null and "bulk_sales"."price_per_unit_cents" >= 0));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_by_weight" CHECK (("deferred_sales"."size_id" is not null and "deferred_sales"."price_unit" is null and "deferred_sales"."price_per_unit_cents" is null) or ("deferred_sales"."size_id" is null and "deferred_sales"."quantity" = 1 and "deferred_sales"."price_unit" is not null and "deferred_sales"."price_unit" in ('g', 'kg', 'oz', 'lb') and "deferred_sales"."price_per_unit_cents" is not null and "deferred_sales"."price_per_unit_cents" > 0));
--> statement-breakpoint
-- Milligrams in one of a weight unit, at the business's ounce. As in
-- lib/products milligramsPer: whole numbers, so 16 x 28.35 g is exactly 453.6 g.
CREATE FUNCTION public.weight_unit_milligrams(unit text) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE unit
           WHEN 'g' THEN 1000
           WHEN 'kg' THEN 1000000
           WHEN 'oz' THEN round(ounce * 1000)::bigint
           WHEN 'lb' THEN 16 * round(ounce * 1000)::bigint
         END
    FROM (SELECT coalesce((SELECT grams_per_ounce FROM business_settings WHERE id = 1), 28)
                 AS ounce) business;
$$;
--> statement-breakpoint
-- A sale's brand and name are its product's, and its size's label and amount
-- are its size's. Copied when the product or size is set or changed, and left
-- alone otherwise: a merge of brands repoints the sale and the product
-- together, and a size renamed later leaves past sales as they were.
--   SC020  The size is one of the product's type.
--   SC041  A sale with no size is sold by weight, which only a weight type is.
-- A sale sold by weight is priced here on every write: its weight at its price
-- per unit, rounded half up to the cent.
CREATE OR REPLACE FUNCTION public.sale_follows_product() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  product_type bigint;
  product_kind text;
  size_type bigint;
  -- A delivery check always has a size; only the sales are sold by weight.
  by_weight boolean := NEW.size_id IS NULL AND TG_TABLE_NAME <> 'pack_receipts';
  unit_mg numeric;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.size_id IS DISTINCT FROM OLD.size_id THEN
    SELECT p.brand_id, p.variety_id, p.product_type_id, t.unit_kind
      INTO NEW.brand_id, NEW.variety_id, product_type, product_kind
      FROM products p JOIN product_types t ON t.id = p.product_type_id
     WHERE p.id = NEW.product_id;
    IF by_weight THEN
      IF product_kind IS DISTINCT FROM 'weight' THEN
        RAISE EXCEPTION 'Product % is sold by count, not by weight.', NEW.product_id
          USING ERRCODE = 'SC041';
      END IF;
      NEW.size_label := 'By weight';
    ELSE
      SELECT product_type_id, label, amount INTO size_type, NEW.size_label, NEW.size_amount
        FROM product_sizes WHERE id = NEW.size_id;
      IF size_type IS DISTINCT FROM product_type THEN
        RAISE EXCEPTION 'Size % is not a size of product %''s type.', NEW.size_id, NEW.product_id
          USING ERRCODE = 'SC020';
      END IF;
    END IF;
  END IF;

  IF by_weight THEN
    unit_mg := weight_unit_milligrams(NEW.price_unit);
    -- A missing or unknown unit is left to the by_weight check to refuse.
    IF unit_mg IS NOT NULL AND NEW.price_per_unit_cents IS NOT NULL THEN
      NEW.unit_price_cents := floor((2 * (NEW.size_amount * 1000) * NEW.price_per_unit_cents
                                     + unit_mg) / (2 * unit_mg))::bigint;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC037: a written-off credit sale is fixed. Sold by weight, what it was is
-- also its weight and its price per unit, so those are fixed with the rest.
DROP TRIGGER deferred_sales_write_off_final ON public.deferred_sales;--> statement-breakpoint
CREATE TRIGGER deferred_sales_write_off_final BEFORE UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_write_off_final('business_date', 'product_id', 'size_id', 'size_amount', 'quantity', 'unit_price_cents', 'price_unit', 'price_per_unit_cents');
