-- Volume units (testing Statcat as six business types, the owner's choice of
-- 2026-12-19).
--
-- A product type was measured by weight (grams) or by count (units), so a
-- bar's spirits, a shop's olive oil or a dispensary's tinctures had to be
-- typed as grams or as bottles. A type may now be measured by volume:
--
--   product_types.unit_kind   'volume', alongside 'weight' and 'count'.
--   measure_unit, cost_unit   ml, l or floz for a volume type, its stock
--                             kept in millilitres to the microlitre as a
--                             weight type's is kept in grams to the
--                             milligram. A volume type given no units is
--                             millilitres costed per litre.
--   price_unit                a sale sold by its measure (0006) may be priced
--                             per ml, l or floz, of a volume type only.
--
-- A fluid ounce is the US one to the hundredth of a millilitre, 29.57 ml, so
-- a tenth of one is whole microlitres, as lib/products.ts milligramsPer has
-- it. The business's grams per ounce plays no part in volume, so a volume
-- type does not lock it (business_weights_recorded is unchanged).
--
--   SC094  A sale or saved price per a unit of the other measure: per a
--          kilogram of a volume type, or per a litre of a weight type.
ALTER TABLE "bulk_sales" DROP CONSTRAINT "bulk_sales_by_weight";--> statement-breakpoint
ALTER TABLE "deferred_sales" DROP CONSTRAINT "deferred_sales_by_weight";--> statement-breakpoint
ALTER TABLE "product_types" DROP CONSTRAINT "product_types_unit_kind";--> statement-breakpoint
ALTER TABLE "product_types" DROP CONSTRAINT "product_types_weight_units";--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_by_weight" CHECK ("bulk_sales"."charge_label" is not null or (("bulk_sales"."size_id" is not null and "bulk_sales"."price_unit" is null and "bulk_sales"."price_per_unit_cents" is null) or ("bulk_sales"."size_id" is null and "bulk_sales"."quantity" = 1 and "bulk_sales"."price_unit" is not null and "bulk_sales"."price_unit" in ('g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz') and "bulk_sales"."price_per_unit_cents" is not null and "bulk_sales"."price_per_unit_cents" >= 0)));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_by_weight" CHECK ("deferred_sales"."charge_label" is not null or (("deferred_sales"."size_id" is not null and "deferred_sales"."price_unit" is null and "deferred_sales"."price_per_unit_cents" is null) or ("deferred_sales"."size_id" is null and "deferred_sales"."quantity" = 1 and "deferred_sales"."price_unit" is not null and "deferred_sales"."price_unit" in ('g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz') and "deferred_sales"."price_per_unit_cents" is not null and "deferred_sales"."price_per_unit_cents" > 0)));--> statement-breakpoint
ALTER TABLE "product_types" ADD CONSTRAINT "product_types_unit_kind" CHECK ("product_types"."unit_kind" in ('weight', 'volume', 'count'));--> statement-breakpoint
ALTER TABLE "product_types" ADD CONSTRAINT "product_types_weight_units" CHECK (("product_types"."unit_kind" = 'count' and "product_types"."measure_unit" is null and "product_types"."cost_unit" is null) or ("product_types"."unit_kind" = 'weight' and "product_types"."measure_unit" in ('g', 'kg', 'oz', 'lb') and "product_types"."cost_unit" in ('g', 'kg', 'oz', 'lb')) or ("product_types"."unit_kind" = 'volume' and "product_types"."measure_unit" in ('ml', 'l', 'floz') and "product_types"."cost_unit" in ('ml', 'l', 'floz')));--> statement-breakpoint
-- Thousandths of the base unit in one of a unit: milligrams in a weight unit
-- at the business's ounce, as before, or microlitres in a volume unit.
CREATE OR REPLACE FUNCTION public.weight_unit_milligrams(unit text) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE unit
           WHEN 'g' THEN 1000
           WHEN 'kg' THEN 1000000
           WHEN 'oz' THEN round(ounce * 1000)::bigint
           WHEN 'lb' THEN 16 * round(ounce * 1000)::bigint
           WHEN 'ml' THEN 1000
           WHEN 'l' THEN 1000000
           WHEN 'floz' THEN 29570
         END
    FROM (SELECT coalesce((SELECT grams_per_ounce FROM business_settings WHERE id = 1), 28)
                 AS ounce) business;
$$;
--> statement-breakpoint
-- Which measure a unit is of: 'weight', 'volume', or null for none.
CREATE FUNCTION public.measure_unit_kind(unit text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE WHEN unit IN ('g', 'kg', 'oz', 'lb') THEN 'weight'
              WHEN unit IN ('ml', 'l', 'floz') THEN 'volume'
         END;
$$;
--> statement-breakpoint
-- SC021: as in 0005, with a volume type's units filled as millilitres costed
-- per litre when none are given.
CREATE OR REPLACE FUNCTION public.enforce_product_type() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.unit_kind = 'weight' THEN
    NEW.measure_unit := coalesce(NEW.measure_unit, 'g');
    NEW.cost_unit := coalesce(NEW.cost_unit, 'lb');
  ELSIF NEW.unit_kind = 'volume' THEN
    NEW.measure_unit := coalesce(NEW.measure_unit, 'ml');
    NEW.cost_unit := coalesce(NEW.cost_unit, 'l');
  ELSE
    NEW.measure_unit := NULL;
    NEW.cost_unit := NULL;
  END IF;

  IF TG_OP = 'UPDATE'
     AND (NEW.unit_kind IS DISTINCT FROM OLD.unit_kind
          -- A weight type from before units is given its first ones once.
          OR (OLD.cost_unit IS NOT NULL
              AND (NEW.measure_unit IS DISTINCT FROM OLD.measure_unit
                   OR NEW.cost_unit IS DISTINCT FROM OLD.cost_unit)))
     AND EXISTS (SELECT 1 FROM products WHERE product_type_id = NEW.id) THEN
    RAISE EXCEPTION 'Product type % has products; its unit cannot change.', NEW.id
      USING ERRCODE = 'SC021';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As in 0006, with a volume type sold by its measure as a weight type is:
--   SC020  The size is one of the product's type.
--   SC041  A sale with no size is sold by its measure, which a count type is not.
--   SC094  Its price is per a unit of the product's own measure.
-- Labelled "By volume" for a volume type, "By weight" otherwise.
CREATE OR REPLACE FUNCTION public.sale_follows_product() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  product_type bigint;
  product_kind text;
  size_type bigint;
  -- A delivery check always has a size; only the sales are sold by measure.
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
      IF product_kind IS NULL OR product_kind NOT IN ('weight', 'volume') THEN
        RAISE EXCEPTION 'Product % is sold by count, not by weight.', NEW.product_id
          USING ERRCODE = 'SC041';
      END IF;
      NEW.size_label := CASE product_kind WHEN 'volume' THEN 'By volume' ELSE 'By weight' END;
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
    IF NEW.price_unit IS NOT NULL THEN
      IF product_kind IS NULL THEN
        SELECT t.unit_kind INTO product_kind
          FROM products p JOIN product_types t ON t.id = p.product_type_id
         WHERE p.id = NEW.product_id;
      END IF;
      IF measure_unit_kind(NEW.price_unit) IS DISTINCT FROM product_kind
         AND measure_unit_kind(NEW.price_unit) IS NOT NULL THEN
        RAISE EXCEPTION 'Product % is sold by %, so it is not priced per %.',
          NEW.product_id, product_kind, NEW.price_unit
          USING ERRCODE = 'SC094';
      END IF;
    END IF;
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
-- SC041 as in 0027: a saved price with no size is per the product's measure,
-- which a volume type has as a weight type does.
CREATE OR REPLACE FUNCTION public.enforce_product_price() RETURNS trigger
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
    IF product_kind IS NULL OR product_kind NOT IN ('weight', 'volume') THEN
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
