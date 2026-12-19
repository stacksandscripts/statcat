-- Sales tax in counter takings (the accounting review, 2026-12-18; the
-- owner's choice of "a rate on each counter line").
--
-- Only invoices carried sales tax, so a shop that charges it at the counter
-- counted the tax as revenue and had no figure for its tax return.
--
--   revenue_lines.tax_rate_id       the tax in a counter line's takings, set
--                                   by the owner. None by default.
--   counter_revenue_lines.tax_*     each day's entry keeps the name and
--                                   percent its line had when the entry was
--                                   first written (set here, never by the
--                                   app, and kept when the amount is
--                                   corrected), and tax_cents is the part of
--                                   the takings that is tax at that percent:
--                                   takings x percent / (100 + percent).
--                                   Changing a line's rate changes later
--                                   entries only, and entries from before
--                                   this migration carry no tax.
--   counter_revenue                 a day's counter revenue: its takings
--                                   less the tax in them. What reports read.
ALTER TABLE "counter_revenue_lines" ADD COLUMN "tax_name" text;--> statement-breakpoint
ALTER TABLE "counter_revenue_lines" ADD COLUMN "tax_percent" numeric(6, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "counter_revenue_lines" ADD COLUMN "tax_cents" bigint GENERATED ALWAYS AS (round(amount_cents::numeric * tax_percent / (100 + tax_percent))::bigint) STORED;--> statement-breakpoint
ALTER TABLE "revenue_lines" ADD COLUMN "tax_rate_id" bigint;--> statement-breakpoint
ALTER TABLE "revenue_lines" ADD CONSTRAINT "revenue_lines_tax_rate_id_tax_rates_id_fk" FOREIGN KEY ("tax_rate_id") REFERENCES "public"."tax_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counter_revenue_lines" ADD CONSTRAINT "counter_revenue_lines_tax" CHECK ("counter_revenue_lines"."tax_percent" >= 0 and "counter_revenue_lines"."tax_percent" <= 100 and ("counter_revenue_lines"."tax_name" is null) = ("counter_revenue_lines"."tax_percent" = 0));
--> statement-breakpoint
CREATE FUNCTION public.stamp_counter_line_tax() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The rate an entry was taken under is part of the entry.
    NEW.tax_name := OLD.tax_name;
    NEW.tax_percent := OLD.tax_percent;
    RETURN NEW;
  END IF;

  SELECT t.name, t.percent INTO NEW.tax_name, NEW.tax_percent
    FROM revenue_lines l
    JOIN tax_rates t ON t.id = l.tax_rate_id
   WHERE l.id = NEW.line_id AND t.percent > 0;
  IF NOT FOUND THEN
    NEW.tax_name := NULL;
    NEW.tax_percent := 0;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_tax BEFORE INSERT OR UPDATE ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.stamp_counter_line_tax();
--> statement-breakpoint
CREATE VIEW public.counter_revenue AS
 SELECT r.id,
    r.shop_id,
    r.business_date,
    (r.amount_cents - coalesce(t.cents, 0))::bigint AS amount_cents,
    coalesce(t.cents, 0)::bigint AS tax_cents,
    r.amount_cents AS takings_cents,
    r.notes,
    r.voided_at
   FROM public.daily_revenue r
     LEFT JOIN ( SELECT l.daily_revenue_id, sum(l.tax_cents) AS cents
           FROM public.counter_revenue_lines l
          GROUP BY l.daily_revenue_id) t ON t.daily_revenue_id = r.id;
--> statement-breakpoint
GRANT SELECT ON TABLE public.counter_revenue TO statcat_app;
