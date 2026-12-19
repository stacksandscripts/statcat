-- Sales tax on product sales (testing Statcat as six business types, the
-- owner's choice of 2026-12-19).
--
-- Only invoices and counter takings carried sales tax, so a shop recording
-- each product it sold, such as a dispensary or a shop in a VAT country,
-- counted the tax as revenue and had no figure for its tax return.
--
--   product_types.tax_rate_id        the tax a sale of this type charges off
--                                    an invoice, set by the owner. None by
--                                    default.
--   business_settings.prices_include_tax
--                                    whether a typed price already has the
--                                    tax in it (VAT, GST) or has it added on
--                                    top (US sales tax). Off by default.
--   bulk_sales.tax_name, tax_included each sale off an invoice keeps the
--                                    name, percent and inclusion it was first
--                                    written under (stamped here, never by
--                                    the app, and kept when it is corrected).
--   bulk_sales.line_total_cents      still the line before tax: a price with
--                                    the tax in it has it taken out, price x
--                                    percent / (100 + percent), rounded half
--                                    up, the way counter takings are (0046).
--   bulk_sales.tax_cents             that tax, or the tax added on top.
--
-- Invoice lines are as they were: the invoice's percent, added on top.
-- Sales already written carry no tax.
ALTER TABLE "bulk_sales" ADD COLUMN "tax_name" text;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "tax_included" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "line_total_cents" SET EXPRESSION AS (quantity * unit_price_cents - discount_cents - CASE WHEN tax_included THEN round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / (100 + tax_percent))::bigint ELSE 0 END);--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "tax_cents" SET EXPRESSION AS (CASE WHEN tax_included THEN round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / (100 + tax_percent))::bigint ELSE round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / 100)::bigint END);--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "prices_include_tax" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_types" ADD COLUMN "tax_rate_id" bigint;--> statement-breakpoint
ALTER TABLE "product_types" ADD CONSTRAINT "product_types_tax_rate_id_tax_rates_id_fk" FOREIGN KEY ("tax_rate_id") REFERENCES "public"."tax_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_sales" DROP CONSTRAINT "bulk_sales_tax_percent";--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_tax_percent" CHECK ("bulk_sales"."tax_percent" >= 0 and "bulk_sales"."tax_percent" <= 100 and ("bulk_sales"."invoice_id" is not null or ("bulk_sales"."tax_name" is null) = ("bulk_sales"."tax_percent" = 0)) and ("bulk_sales"."invoice_id" is null or ("bulk_sales"."tax_name" is null and not "bulk_sales"."tax_included")));
--> statement-breakpoint
-- A sale off an invoice takes its type's tax when it is written, and keeps
-- it: a correction changes the amounts, never the rate it was made under.
-- A charge is only ever on an invoice (0017), so it is never stamped here.
CREATE FUNCTION public.stamp_product_sale_tax() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.tax_name := OLD.tax_name;
    NEW.tax_included := OLD.tax_included;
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

  SELECT t.name, t.percent, coalesce(s.prices_include_tax, false)
    INTO NEW.tax_name, NEW.tax_percent, NEW.tax_included
    FROM products p
    JOIN product_types y ON y.id = p.product_type_id
    JOIN tax_rates t ON t.id = y.tax_rate_id
    LEFT JOIN business_settings s ON s.id = 1
   WHERE p.id = NEW.product_id AND t.percent > 0;
  IF NOT FOUND THEN
    NEW.tax_name := NULL;
    NEW.tax_percent := 0;
    NEW.tax_included := false;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bulk_sales_tax BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.stamp_product_sale_tax();
