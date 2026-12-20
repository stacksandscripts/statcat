-- Tips and other money held for others (testing Statcat as six business
-- types, the owner's choice of 2026-12-19).
--
-- A counter line's takings were always revenue, so a restaurant's card tips,
-- a salon's tips or a club's dancers' share counted as the business's
-- income, and paying them out read as a cost. A line may now be held for
-- others:
--
--   revenue_lines.held_for_others  the owner's: this line's takings are in
--                                  the till for someone else. Such a line
--                                  carries no sales tax.
--   counter_revenue_lines.held     each day's entry keeps what its line was
--                                  when first written (set here, never by
--                                  the app, and kept when the amount is
--                                  corrected), so changing the line changes
--                                  later days only.
--   held_cents, revenue_cents      what of an entry's takings is held, and
--                                  what is revenue (takings less tax, or
--                                  nothing when held).
--   counter_revenue                a day's counter revenue is now its
--                                  takings less tax and less what is held,
--                                  with held_cents beside it.
--
-- Paying held money out is an expense in a category that is not a cost
-- (migration 0042), so it leaves the till without lowering profit.
ALTER TABLE "counter_revenue_lines" ADD COLUMN "held" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "counter_revenue_lines" ADD COLUMN "held_cents" bigint GENERATED ALWAYS AS (CASE WHEN held THEN amount_cents ELSE 0 END) STORED;--> statement-breakpoint
ALTER TABLE "counter_revenue_lines" ADD COLUMN "revenue_cents" bigint GENERATED ALWAYS AS (CASE WHEN held THEN 0 ELSE amount_cents - round(amount_cents::numeric * tax_percent / (100 + tax_percent))::bigint END) STORED;--> statement-breakpoint
ALTER TABLE "revenue_lines" ADD COLUMN "held_for_others" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "counter_revenue_lines" ADD CONSTRAINT "counter_revenue_lines_held_untaxed" CHECK (not ("counter_revenue_lines"."held" and "counter_revenue_lines"."tax_percent" <> 0));--> statement-breakpoint
ALTER TABLE "revenue_lines" ADD CONSTRAINT "revenue_lines_held_untaxed" CHECK (not ("revenue_lines"."held_for_others" and "revenue_lines"."tax_rate_id" is not null));--> statement-breakpoint
-- As in 0046, and an entry also keeps whether its line was held. A held
-- entry carries no tax.
CREATE OR REPLACE FUNCTION public.stamp_counter_line_tax() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The rate, and whether it was held, an entry was taken under is part of it.
    NEW.tax_name := OLD.tax_name;
    NEW.tax_percent := OLD.tax_percent;
    NEW.held := OLD.held;
    RETURN NEW;
  END IF;

  NEW.held := coalesce((SELECT l.held_for_others FROM revenue_lines l WHERE l.id = NEW.line_id),
                       false);
  IF NEW.held THEN
    NEW.tax_name := NULL;
    NEW.tax_percent := 0;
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
CREATE OR REPLACE VIEW public.counter_revenue AS
 SELECT r.id,
    r.shop_id,
    r.business_date,
    (r.amount_cents - coalesce(t.tax, 0) - coalesce(t.held, 0))::bigint AS amount_cents,
    coalesce(t.tax, 0)::bigint AS tax_cents,
    r.amount_cents AS takings_cents,
    r.notes,
    r.voided_at,
    coalesce(t.held, 0)::bigint AS held_cents
   FROM public.daily_revenue r
     LEFT JOIN ( SELECT l.daily_revenue_id, sum(l.tax_cents) AS tax, sum(l.held_cents) AS held
           FROM public.counter_revenue_lines l
          GROUP BY l.daily_revenue_id) t ON t.daily_revenue_id = r.id;
