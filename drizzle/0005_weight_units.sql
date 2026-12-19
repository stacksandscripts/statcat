-- A weight type says which unit it is shown and costed in.
--
-- Every weight type kept its stock in grams, showed it in grams and was costed
-- per pound. That suits a shop that sells grams and buys by the pound, and no
-- one else: a poultry wholesaler thinks in kilograms, a deli in pounds. A
-- weight type now has two units, each grams, kilograms, ounces or pounds:
--
--   measure_unit  what its amounts are shown and typed in
--   cost_unit     what its cost is per
--
-- Stock, sizes and sales stay in grams, so nothing already recorded changes
-- meaning. Every weight type already here becomes grams costed per pound, which
-- is what it was; a weight type added without units gets the same. A count
-- type has neither. Both are fixed once a product uses the type (SC021): the
-- cost unit says what every product's cost means, and amounts typed in the
-- measure unit are what corrections show back.
--
-- The amount columns also widen from numeric(10, 3) to numeric(14, 3): ten
-- tonnes was the most one delivery or size could hold, short of a
-- wholesaler's truck. Scale is unchanged, so every value is kept as it is.

ALTER TABLE "bulk_sales" ALTER COLUMN "size_amount" SET DATA TYPE numeric(14, 3);--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "size_amount" SET DATA TYPE numeric(14, 3);--> statement-breakpoint
ALTER TABLE "pack_receipts" ALTER COLUMN "size_amount" SET DATA TYPE numeric(14, 3);--> statement-breakpoint
ALTER TABLE "product_sizes" ALTER COLUMN "amount" SET DATA TYPE numeric(14, 3);--> statement-breakpoint
ALTER TABLE "stock_movements" ALTER COLUMN "amount" SET DATA TYPE numeric(14, 3);--> statement-breakpoint
ALTER TABLE "product_types" ADD COLUMN "measure_unit" text;--> statement-breakpoint
ALTER TABLE "product_types" ADD COLUMN "cost_unit" text;--> statement-breakpoint
-- SC021: the units are fixed once a product uses the type, as the unit kind
-- is. A weight type given no units is grams costed per pound; a count type
-- has none, so a type changed between the two (allowed while unused) follows.
CREATE OR REPLACE FUNCTION public.enforce_product_type() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.unit_kind = 'weight' THEN
    NEW.measure_unit := coalesce(NEW.measure_unit, 'g');
    NEW.cost_unit := coalesce(NEW.cost_unit, 'lb');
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
DROP TRIGGER product_types_rules ON public.product_types;--> statement-breakpoint
CREATE TRIGGER product_types_rules BEFORE INSERT OR UPDATE ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.enforce_product_type();--> statement-breakpoint
-- Fills the units of every weight type already here (the trigger does it).
UPDATE product_types SET measure_unit = NULL WHERE unit_kind = 'weight';--> statement-breakpoint
ALTER TABLE "product_types" ADD CONSTRAINT "product_types_weight_units" CHECK (("product_types"."unit_kind" = 'count' and "product_types"."measure_unit" is null and "product_types"."cost_unit" is null) or ("product_types"."unit_kind" = 'weight' and "product_types"."measure_unit" in ('g', 'kg', 'oz', 'lb') and "product_types"."cost_unit" in ('g', 'kg', 'oz', 'lb')));--> statement-breakpoint
-- SC024 fixed the ounce once a weight size existed. Ounces and pounds are now
-- typed into deliveries and counts as well, so stock of a weight product fixes
-- it too: changing it afterwards would change what those grams were typed as.
CREATE OR REPLACE FUNCTION public.business_weights_recorded() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (SELECT 1 FROM product_sizes s JOIN product_types t ON t.id = s.product_type_id
                  WHERE t.unit_kind = 'weight')
      OR EXISTS (SELECT 1 FROM stock_movements m
                   JOIN products p ON p.id = m.product_id
                   JOIN product_types t ON t.id = p.product_type_id
                  WHERE t.unit_kind = 'weight');
$$;
