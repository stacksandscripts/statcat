-- Repeating bills (the owner, 2026-12-10): rent, utilities, subscriptions and a
-- supplier's regular charges, set up once and listed on the Bills page as each
-- period comes due. Nothing is owed until someone adds a period's bill: the
-- app never writes one by itself.
--
--   bill_schedules       who it is from, under which category, how often, the
--                        first bill's date, when bills are due, and the usual
--                        amount (null when it varies). Set up and changed by an
--                        administrator or the owner. A change applies to bills
--                        added from then on; bills already added keep theirs.
--   bill_schedule_skips  a period passed over, with why. Pausing a schedule
--                        and resuming it skips the periods in between.
--   supplier_bills.schedule_id, period_date
--                        the schedule and period a bill was added for. Its date
--                        is the period's, and one period has at most one live
--                        bill, so two people adding it at once add it once.
--
--   SC072  A schedule is an administrator's or the owner's. It names a payee
--          paid under its category, which neither pays staff nor is the app's
--          own. It stays in its shop, and its cycle and first date are fixed
--          once a period has been added or skipped.
--   SC073  A bill or skip for a schedule is for one of its periods, on or
--          after its first date and not after its end, in its shop, from its
--          payee under its category. A skipped period takes no bill, a period
--          with a live bill is not skipped, and a bill keeps its period.

CREATE TABLE "bill_schedule_skips" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bill_schedule_skips_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"schedule_id" bigint NOT NULL,
	"period_date" date NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "bill_schedule_skips_reason" CHECK ("bill_schedule_skips"."reason" = btrim("bill_schedule_skips"."reason") and char_length("bill_schedule_skips"."reason") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "bill_schedules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bill_schedules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"payee_id" bigint NOT NULL,
	"category_id" bigint NOT NULL,
	"cycle" text NOT NULL,
	"first_date" date NOT NULL,
	"ends_on" date,
	"due_days" integer DEFAULT 0 NOT NULL,
	"amount_cents" bigint,
	"paid_automatically" boolean DEFAULT false NOT NULL,
	"paused_on" date,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "bill_schedules_cycle" CHECK ("bill_schedules"."cycle" in ('weekly', 'fortnightly', 'monthly', 'quarterly', 'yearly')),
	CONSTRAINT "bill_schedules_amount" CHECK ("bill_schedules"."amount_cents" is null or "bill_schedules"."amount_cents" > 0),
	CONSTRAINT "bill_schedules_due_days" CHECK ("bill_schedules"."due_days" between 0 and 365),
	CONSTRAINT "bill_schedules_ends" CHECK ("bill_schedules"."ends_on" is null or "bill_schedules"."ends_on" >= "bill_schedules"."first_date"),
	CONSTRAINT "bill_schedules_automatic" CHECK (not "bill_schedules"."paid_automatically" or "bill_schedules"."amount_cents" is not null)
);
--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "schedule_id" bigint;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "period_date" date;--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD CONSTRAINT "bill_schedule_skips_schedule_id_bill_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."bill_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD CONSTRAINT "bill_schedule_skips_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_payee_id_payees_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."payees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bill_schedule_skips_period_uq" ON "bill_schedule_skips" USING btree ("schedule_id","period_date");--> statement-breakpoint
CREATE INDEX "bill_schedules_shop_idx" ON "bill_schedules" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "bill_schedules_payee_idx" ON "bill_schedules" USING btree ("payee_id");--> statement-breakpoint
CREATE INDEX "bill_schedules_category_idx" ON "bill_schedules" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bill_schedules_idempotency_uq" ON "bill_schedules" USING btree ("idempotency_key") WHERE "bill_schedules"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_schedule_id_bill_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."bill_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_period_uq" ON "supplier_bills" USING btree ("schedule_id","period_date") WHERE "supplier_bills"."schedule_id" is not null and "supplier_bills"."voided_at" is null;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_period" CHECK (("supplier_bills"."schedule_id" is null and "supplier_bills"."period_date" is null) or ("supplier_bills"."schedule_id" is not null and "supplier_bills"."period_date" = "supplier_bills"."business_date"));--> statement-breakpoint
-- The n-th period of a schedule, counted from 0: whole cycles after the first
-- date. Months are counted from the first date, not from the period before,
-- so a schedule on the 31st falls on the 28th in February and the 31st again
-- in March.
CREATE FUNCTION public.bill_schedule_period(p_first date, p_cycle text, p_n integer) RETURNS date
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE p_cycle
    WHEN 'weekly' THEN p_first + 7 * p_n
    WHEN 'fortnightly' THEN p_first + 14 * p_n
    WHEN 'monthly' THEN (p_first + make_interval(months => p_n))::date
    WHEN 'quarterly' THEN (p_first + make_interval(months => 3 * p_n))::date
    WHEN 'yearly' THEN (p_first + make_interval(months => 12 * p_n))::date
  END;
$$;
--> statement-breakpoint
-- Whether a day is one of a schedule's periods.
CREATE FUNCTION public.bill_schedule_has_period(p_schedule bigint, p_date date) RETURNS boolean
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  s record;
  n integer;
BEGIN
  SELECT first_date, ends_on, cycle INTO s FROM bill_schedules WHERE id = p_schedule;
  IF NOT FOUND OR p_date IS NULL OR p_date < s.first_date
     OR (s.ends_on IS NOT NULL AND p_date > s.ends_on) THEN
    RETURN false;
  END IF;
  IF s.cycle IN ('weekly', 'fortnightly') THEN
    n := (p_date - s.first_date) / CASE s.cycle WHEN 'weekly' THEN 7 ELSE 14 END;
  ELSE
    n := ((extract(year FROM p_date) - extract(year FROM s.first_date)) * 12
          + extract(month FROM p_date) - extract(month FROM s.first_date))::integer
         / CASE s.cycle WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 ELSE 12 END;
  END IF;
  RETURN bill_schedule_period(s.first_date, s.cycle, n) = p_date;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_bill_schedule() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  cat record;
BEGIN
  IF current_user = 'statcat_app' AND current_actor_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only an administrator or the owner sets up repeating bills.'
      USING ERRCODE = 'SC072';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.category_id <> OLD.category_id OR NEW.payee_id <> OLD.payee_id THEN
    SELECT pays_staff, system_key INTO cat FROM expense_categories WHERE id = NEW.category_id;
    IF cat.pays_staff OR cat.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'A repeating bill is not filed under category %, which pays staff or is the app''s own.',
        NEW.category_id USING ERRCODE = 'SC072';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM payee_categories
       WHERE payee_id = NEW.payee_id AND category_id = NEW.category_id AND is_active
    ) THEN
      RAISE EXCEPTION 'Payee % is not paid under category %.', NEW.payee_id, NEW.category_id
        USING ERRCODE = 'SC072';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.shop_id <> OLD.shop_id THEN
      RAISE EXCEPTION 'Repeating bill % stays in its shop.', NEW.id USING ERRCODE = 'SC072';
    END IF;
    IF (NEW.cycle <> OLD.cycle OR NEW.first_date <> OLD.first_date)
       AND (EXISTS (SELECT 1 FROM supplier_bills WHERE schedule_id = NEW.id)
            OR EXISTS (SELECT 1 FROM bill_schedule_skips WHERE schedule_id = NEW.id)) THEN
      RAISE EXCEPTION 'Repeating bill % has periods added or skipped, so how often it comes and its first date are fixed.',
        NEW.id USING ERRCODE = 'SC072';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_scheduled_bill() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.schedule_id IS DISTINCT FROM OLD.schedule_id
       OR NEW.period_date IS DISTINCT FROM OLD.period_date THEN
      RAISE EXCEPTION 'Bill % keeps the repeating bill and period it was added for.', NEW.id
        USING ERRCODE = 'SC073';
    END IF;
    IF NEW.schedule_id IS NULL OR (NEW.shop_id = OLD.shop_id AND NEW.payee_id = OLD.payee_id
                                   AND NEW.category_id = OLD.category_id) THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.schedule_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Adding a period and skipping it wait for each other here, so both cannot pass.
  SELECT shop_id, payee_id, category_id INTO s
    FROM bill_schedules WHERE id = NEW.schedule_id FOR NO KEY UPDATE;
  IF TG_OP = 'INSERT' AND (s.shop_id <> NEW.shop_id OR s.payee_id <> NEW.payee_id
                           OR s.category_id <> NEW.category_id) THEN
    RAISE EXCEPTION 'A bill for repeating bill % is in its shop, from its payee, under its category.',
      NEW.schedule_id USING ERRCODE = 'SC073';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.shop_id <> OLD.shop_id THEN
    RAISE EXCEPTION 'Bill % stays in the shop of its repeating bill.', NEW.id
      USING ERRCODE = 'SC073';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT bill_schedule_has_period(NEW.schedule_id, NEW.period_date) THEN
      RAISE EXCEPTION '% is not a period of repeating bill %.', NEW.period_date, NEW.schedule_id
        USING ERRCODE = 'SC073';
    END IF;
    IF EXISTS (SELECT 1 FROM bill_schedule_skips
                WHERE schedule_id = NEW.schedule_id AND period_date = NEW.period_date) THEN
      RAISE EXCEPTION 'The period of % was skipped, so it takes no bill.', NEW.period_date
        USING ERRCODE = 'SC073';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_bill_schedule_skip() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  shop bigint;
BEGIN
  SELECT shop_id INTO shop FROM bill_schedules WHERE id = NEW.schedule_id FOR NO KEY UPDATE;
  IF NOT actor_may_work_in(shop) THEN
    RAISE EXCEPTION 'You do not work at shop %, so nothing was saved there (%).', shop, TG_TABLE_NAME
      USING ERRCODE = 'SC050';
  END IF;
  IF NOT bill_schedule_has_period(NEW.schedule_id, NEW.period_date) THEN
    RAISE EXCEPTION '% is not a period of repeating bill %.', NEW.period_date, NEW.schedule_id
      USING ERRCODE = 'SC073';
  END IF;
  IF EXISTS (SELECT 1 FROM supplier_bills
              WHERE schedule_id = NEW.schedule_id AND period_date = NEW.period_date
                AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'The period of % has a bill, so it is not skipped. Void the bill first.',
      NEW.period_date USING ERRCODE = 'SC073';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bill_schedules_rules BEFORE INSERT OR UPDATE ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.enforce_bill_schedule();--> statement-breakpoint
CREATE TRIGGER bill_schedules_audit AFTER INSERT OR DELETE OR UPDATE ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER bill_schedules_initial_version BEFORE INSERT ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER bill_schedules_no_delete BEFORE DELETE ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER bill_schedules_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER bill_schedules_version BEFORE UPDATE ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER bill_schedules_shop_access BEFORE INSERT OR UPDATE ON public.bill_schedules FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER bill_schedule_skips_rules BEFORE INSERT OR UPDATE ON public.bill_schedule_skips FOR EACH ROW EXECUTE FUNCTION public.enforce_bill_schedule_skip();--> statement-breakpoint
CREATE TRIGGER bill_schedule_skips_audit AFTER INSERT OR DELETE OR UPDATE ON public.bill_schedule_skips FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER bill_schedule_skips_no_delete BEFORE DELETE ON public.bill_schedule_skips FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER supplier_bills_schedule BEFORE INSERT OR UPDATE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.enforce_scheduled_bill();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.bill_schedules TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.bill_schedules_id_seq TO statcat_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.bill_schedule_skips TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.bill_schedule_skips_id_seq TO statcat_app;
