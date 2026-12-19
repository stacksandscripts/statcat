-- Pay types and a daily cycle (the owner, 2026-12-05).
--
-- A shop pays people in different ways at once: a salary, a weekly wage, a
-- day worker paid each evening. So how a person's pay is worked out is now
-- separate from how often they are paid:
--
--   * staff.pay_basis says what pay_cents means: a fixed amount each time
--     ('fixed', as every profile so far), or a rate for each day or each
--     hour worked ('day', 'hour');
--   * staff.pay_cycle may also be 'daily'.
--
-- Pay worked out from a rate records how many days or hours it was for,
-- which of the two, and the rate at the time (expenses.pay_units, pay_unit,
-- pay_rate_cents), all three or none, so an entry still reads right after
-- the rate changes. The amount stays what was actually paid.
--
-- The pay type is part of a person's pay terms, so it is the owner's to set
-- (SC057).

ALTER TABLE "staff" DROP CONSTRAINT "staff_pay_cycle";--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "pay_units" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "pay_unit" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "pay_rate_cents" bigint;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "pay_basis" text DEFAULT 'fixed' NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_pay_units" CHECK (num_nulls("expenses"."pay_units", "expenses"."pay_unit", "expenses"."pay_rate_cents") = 3 or (num_nulls("expenses"."pay_units", "expenses"."pay_unit", "expenses"."pay_rate_cents", "expenses"."staff_id") = 0 and "expenses"."pay_units" > 0 and "expenses"."pay_unit" in ('day', 'hour') and "expenses"."pay_rate_cents" > 0));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_pay_basis" CHECK ("staff"."pay_basis" in ('fixed', 'day', 'hour'));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_pay_cycle" CHECK ("staff"."pay_cycle" in ('daily', 'weekly', 'fortnightly', 'monthly', 'irregular'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_staff_pay_terms() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.pay_cents IS NULL AND NEW.pay_cycle IS NULL AND NEW.pay_basis = 'fixed'
       AND NEW.started_on IS NULL AND NEW.ended_on IS NULL
       AND NEW.user_id IS NULL AND NOT NEW.all_shops THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.pay_cents IS NOT DISTINCT FROM OLD.pay_cents
     AND NEW.pay_cycle IS NOT DISTINCT FROM OLD.pay_cycle
     AND NEW.pay_basis = OLD.pay_basis
     AND NEW.started_on IS NOT DISTINCT FROM OLD.started_on
     AND NEW.ended_on IS NOT DISTINCT FROM OLD.ended_on
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
     AND NEW.all_shops = OLD.all_shops THEN
    RETURN NEW;
  END IF;

  IF current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner sets what a person is paid, their account and their shops.'
      USING ERRCODE = 'SC057';
  END IF;
  RETURN NEW;
END;
$$;
