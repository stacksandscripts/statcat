-- Staff profiles, for the Pay page (the owner, 2026-12-05).
--
-- A staff member was a name and nothing else, shared by every shop. Each now
-- carries what the Pay page needs:
--
--   * what they are usually paid and how often (weekly, fortnightly, monthly,
--     or irregular for someone paid now and then), and the days they started
--     and finished. All optional. They describe what is expected: no expense
--     is created or changed by them;
--   * the shops they work in (staff_shops), or every shop (all_shops), as
--     accounts have (migration 0018). Everyone already on the list keeps
--     every shop. A person added from a shop's list works in that shop;
--   * their own sign-in account, optionally (user_id). One account, one
--     person.
--
--   SC057  A person's pay terms, their account, and whether they work in
--          every shop are the owner's to set, as who was paid what is the
--          owner's to see. Anyone who keeps the lists may still add a name,
--          rename it, retire it or merge it, and say the person works in a
--          shop they themselves work in (SC050 covers the rest).
--   SC058  A salary expense names someone who works in its shop. Checked on
--          a new expense and when its person changes.

CREATE TABLE "staff_shops" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_shops_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"staff_id" bigint NOT NULL,
	"shop_id" bigint NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "pay_cents" bigint;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "pay_cycle" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "started_on" date;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "ended_on" date;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "all_shops" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Everyone already on the list keeps every shop (the default above filled
-- them in). A person added from now on works in the shops they are given.
ALTER TABLE "staff" ALTER COLUMN "all_shops" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "staff_shops" ADD CONSTRAINT "staff_shops_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_shops" ADD CONSTRAINT "staff_shops_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_shops_pair_uq" ON "staff_shops" USING btree ("staff_id","shop_id");--> statement-breakpoint
CREATE INDEX "staff_shops_shop_idx" ON "staff_shops" USING btree ("shop_id");--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_user_uq" ON "staff" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_pay_positive" CHECK ("staff"."pay_cents" > 0);--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_pay_cycle" CHECK ("staff"."pay_cycle" in ('weekly', 'fortnightly', 'monthly', 'irregular'));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_ended_after_started" CHECK ("staff"."ended_on" >= "staff"."started_on");
--> statement-breakpoint
-- Whether a staff member works in a shop.
CREATE FUNCTION public.staff_works_in(p_staff bigint, p_shop bigint) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce((SELECT all_shops FROM staff WHERE id = p_staff), false)
      OR EXISTS (SELECT 1 FROM staff_shops
                  WHERE staff_id = p_staff AND shop_id = p_shop AND is_active);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_works_in(p_staff bigint, p_shop bigint) FROM PUBLIC;--> statement-breakpoint
GRANT ALL ON FUNCTION public.staff_works_in(p_staff bigint, p_shop bigint) TO statcat_app;
--> statement-breakpoint
CREATE FUNCTION public.enforce_staff_pay_terms() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.pay_cents IS NULL AND NEW.pay_cycle IS NULL
       AND NEW.started_on IS NULL AND NEW.ended_on IS NULL
       AND NEW.user_id IS NULL AND NOT NEW.all_shops THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.pay_cents IS NOT DISTINCT FROM OLD.pay_cents
     AND NEW.pay_cycle IS NOT DISTINCT FROM OLD.pay_cycle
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
--> statement-breakpoint
CREATE TRIGGER staff_pay_terms BEFORE INSERT OR UPDATE ON public.staff FOR EACH ROW EXECUTE FUNCTION public.enforce_staff_pay_terms();
--> statement-breakpoint
CREATE FUNCTION public.enforce_expense_staff_shop() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.staff_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.staff_id IS NOT DISTINCT FROM OLD.staff_id THEN
    RETURN NEW;
  END IF;
  IF NOT staff_works_in(NEW.staff_id, NEW.shop_id) THEN
    RAISE EXCEPTION 'Staff member % does not work at shop %.', NEW.staff_id, NEW.shop_id
      USING ERRCODE = 'SC058';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expenses_staff_shop BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_expense_staff_shop();--> statement-breakpoint
CREATE TRIGGER staff_shops_audit AFTER INSERT OR DELETE OR UPDATE ON public.staff_shops FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER staff_shops_initial_version BEFORE INSERT ON public.staff_shops FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER staff_shops_shop_access BEFORE INSERT OR UPDATE ON public.staff_shops FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER staff_shops_version BEFORE UPDATE ON public.staff_shops FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
