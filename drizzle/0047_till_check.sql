-- The daily till check (the accounting review, 2026-12-18; the owner's choice
-- of "cash count each day").
--
-- A day held what was taken, but not how much of it was cash or what the
-- till should hold, so nobody could see a till that was over or short.
--
--   till_checks  one check of a shop's till on a day: the cash it started
--                with, the cash taken, the cash paid out of it and the cash
--                counted at the end. expected_cents and difference_cents are
--                worked out here (over when positive, short when negative).
--                It measures the till and is in no figure of revenue or
--                profit. A shop has one standing check a day.
--
--   SC091  A day's till is checked once: a second check waits until the
--          first is voided. A check is fixed once written: it is only
--          voided, once, with a reason, and a voided one stays so.

CREATE TABLE "till_checks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "till_checks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"float_cents" bigint DEFAULT 0 NOT NULL,
	"cash_in_cents" bigint NOT NULL,
	"cash_out_cents" bigint DEFAULT 0 NOT NULL,
	"counted_cents" bigint NOT NULL,
	"expected_cents" bigint GENERATED ALWAYS AS (float_cents + cash_in_cents - cash_out_cents) STORED,
	"difference_cents" bigint GENERATED ALWAYS AS (counted_cents - (float_cents + cash_in_cents - cash_out_cents)) STORED,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "till_checks_amounts" CHECK ("till_checks"."float_cents" between 0 and 100000000000 and "till_checks"."cash_in_cents" between 0 and 100000000000 and "till_checks"."cash_out_cents" between 0 and 100000000000 and "till_checks"."counted_cents" between 0 and 100000000000),
	CONSTRAINT "till_checks_text_len" CHECK (("till_checks"."notes" is null or char_length("till_checks"."notes") <= 2000) and ("till_checks"."void_reason" is null or char_length("till_checks"."void_reason") <= 500))
);
--> statement-breakpoint
ALTER TABLE "till_checks" ADD CONSTRAINT "till_checks_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_checks" ADD CONSTRAINT "till_checks_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_checks" ADD CONSTRAINT "till_checks_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_checks" ADD CONSTRAINT "till_checks_voided_by_app_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "till_checks_day_uq" ON "till_checks" USING btree ("shop_id","business_date") WHERE "till_checks"."voided_at" is null;--> statement-breakpoint
CREATE INDEX "till_checks_shop_date_idx" ON "till_checks" USING btree ("shop_id","business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "till_checks_idempotency_uq" ON "till_checks" USING btree ("idempotency_key") WHERE "till_checks"."idempotency_key" is not null;
--> statement-breakpoint
CREATE FUNCTION public.enforce_till_check() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.voided_at IS NOT NULL THEN
      RAISE EXCEPTION 'A till check is written standing, and voided later.' USING ERRCODE = 'SC091';
    END IF;
    IF EXISTS (
      SELECT 1 FROM till_checks
       WHERE shop_id = NEW.shop_id AND business_date = NEW.business_date AND voided_at IS NULL
    ) THEN
      RAISE EXCEPTION 'The till of shop % was already checked for %.', NEW.shop_id, NEW.business_date
        USING ERRCODE = 'SC091';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.voided_at IS NOT NULL AND (NEW.voided_at IS NULL OR NEW.voided_at <> OLD.voided_at
       OR NEW.void_reason IS DISTINCT FROM OLD.void_reason) THEN
    RAISE EXCEPTION 'Till check % was voided and stays so.', NEW.id USING ERRCODE = 'SC091';
  END IF;
  IF NEW.shop_id <> OLD.shop_id OR NEW.business_date <> OLD.business_date
     OR NEW.float_cents <> OLD.float_cents OR NEW.cash_in_cents <> OLD.cash_in_cents
     OR NEW.cash_out_cents <> OLD.cash_out_cents OR NEW.counted_cents <> OLD.counted_cents
     OR NEW.notes IS DISTINCT FROM OLD.notes THEN
    RAISE EXCEPTION 'Till check % is fixed; void it and count again.', NEW.id
      USING ERRCODE = 'SC091';
  END IF;
  IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL
     AND (NEW.void_reason IS NULL OR btrim(NEW.void_reason) = '') THEN
    RAISE EXCEPTION 'Voiding till check % needs a reason.', NEW.id USING ERRCODE = 'SC091';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER till_checks_rules BEFORE INSERT OR UPDATE ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.enforce_till_check();--> statement-breakpoint
CREATE TRIGGER till_checks_audit AFTER INSERT OR DELETE OR UPDATE ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER till_checks_closed_period BEFORE INSERT OR UPDATE ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();--> statement-breakpoint
CREATE TRIGGER till_checks_initial_version BEFORE INSERT ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER till_checks_no_delete BEFORE DELETE ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER till_checks_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER till_checks_version BEFORE UPDATE ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER till_checks_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();--> statement-breakpoint
CREATE TRIGGER till_checks_shop_access BEFORE INSERT OR UPDATE ON public.till_checks FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.till_checks TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.till_checks_id_seq TO statcat_app;
