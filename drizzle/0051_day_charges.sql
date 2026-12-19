-- Services and items without stock on the day's page (testing Statcat as six
-- business types, the owner's choice of 2026-12-19).
--
-- A charge (migration 0017: a label, a quantity and a price, no product, no
-- stock) could only be a line of an invoice, so a salon's cut, a cover
-- charge or an item a shop does not count had nowhere to go but a counter
-- total. A charge may now be sold on the day's page like a product sale:
--
--   bulk_sales_charge     no longer needs an invoice.
--   bulk_sales.tax_rate_id the tax a charge off an invoice was rung up with,
--                         chosen on the form (a charge has no product type);
--                         only on such a charge (bulk_sales_tax_rate). Its
--                         name and percent are stamped from it as the charge
--                         is written, added on top or taken out of the price
--                         as the business's prices are (0050), and kept.
--   bulk_sales_feature    a charge takes no stock, so it is taken with
--                         Products & stock switched off.
--
--   SC093  A charge rung up with a sales tax that is no longer charged.
ALTER TABLE "bulk_sales" DROP CONSTRAINT "bulk_sales_charge";--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "tax_rate_id" bigint;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_tax_rate_id_tax_rates_id_fk" FOREIGN KEY ("tax_rate_id") REFERENCES "public"."tax_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_tax_rate" CHECK ("bulk_sales"."tax_rate_id" is null or ("bulk_sales"."charge_label" is not null and "bulk_sales"."invoice_id" is null));--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_charge" CHECK (("bulk_sales"."charge_label" is null and "bulk_sales"."product_id" is not null and "bulk_sales"."brand_id" is not null and "bulk_sales"."variety_id" is not null and "bulk_sales"."size_label" is not null and "bulk_sales"."size_amount" is not null) or ("bulk_sales"."charge_label" is not null and "bulk_sales"."charge_label" = btrim("bulk_sales"."charge_label") and length("bulk_sales"."charge_label") between 1 and 80 and "bulk_sales"."product_id" is null and "bulk_sales"."brand_id" is null and "bulk_sales"."variety_id" is null and "bulk_sales"."variant_id" is null and "bulk_sales"."size_id" is null and "bulk_sales"."size_label" is null and "bulk_sales"."size_amount" is null and "bulk_sales"."price_unit" is null and "bulk_sales"."price_per_unit_cents" is null and "bulk_sales"."unit_cost_cents" is null));
--> statement-breakpoint
DROP TRIGGER bulk_sales_feature ON public.bulk_sales;--> statement-breakpoint
CREATE TRIGGER bulk_sales_feature BEFORE INSERT ON public.bulk_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.enforce_feature_enabled('stock');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.stamp_product_sale_tax() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.tax_name := OLD.tax_name;
    NEW.tax_included := OLD.tax_included;
    NEW.tax_rate_id := OLD.tax_rate_id;
    IF NEW.invoice_id IS NULL THEN
      NEW.tax_percent := OLD.tax_percent;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.invoice_id IS NOT NULL THEN
    NEW.tax_name := NULL;
    NEW.tax_included := false;
    RETURN NEW;
  END IF;

  IF NEW.charge_label IS NOT NULL THEN
    -- A charge off an invoice: the rate chosen on the form, if any.
    IF NEW.tax_rate_id IS NOT NULL THEN
      SELECT t.name, t.percent, coalesce(s.prices_include_tax, false)
        INTO NEW.tax_name, NEW.tax_percent, NEW.tax_included
        FROM tax_rates t
        LEFT JOIN business_settings s ON s.id = 1
       WHERE t.id = NEW.tax_rate_id AND t.is_active;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Sales tax % is not charged any more.', NEW.tax_rate_id
          USING ERRCODE = 'SC093';
      END IF;
      IF NEW.tax_percent > 0 THEN
        RETURN NEW;
      END IF;
    END IF;
  ELSE
    SELECT t.name, t.percent, coalesce(s.prices_include_tax, false)
      INTO NEW.tax_name, NEW.tax_percent, NEW.tax_included
      FROM products p
      JOIN product_types y ON y.id = p.product_type_id
      JOIN tax_rates t ON t.id = y.tax_rate_id
      LEFT JOIN business_settings s ON s.id = 1
     WHERE p.id = NEW.product_id AND t.percent > 0;
    IF FOUND THEN
      RETURN NEW;
    END IF;
  END IF;
  NEW.tax_name := NULL;
  NEW.tax_percent := 0;
  NEW.tax_included := false;
  RETURN NEW;
END;
$$;
