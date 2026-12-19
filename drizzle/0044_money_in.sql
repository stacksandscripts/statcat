-- Money in that is not revenue (the accounting review, 2026-12-18).
--
-- Until now every amount that came in was a sale: there was nowhere to put
-- what the owner paid into the business, money it borrowed, or a refund from
-- a supplier (an expense cannot be negative).
--
--   money_in  one amount that came in, on a day, in a shop, of a kind:
--               capital   the owner put it into the business
--               borrowed  a loan the business received
--               refund    a supplier gave money back; names the supplier
--                         and the expense category it was first spent
--                         under, and profit and loss takes it off that
--                         category
--               other     anything else that is not a sale
--             Never revenue. A row is fixed once written, and is voided
--             with a reason if it was wrong.
--
--   SC090  A refund names a supplier paid under its category, which neither
--          pays staff nor is one the app files into. An entry is fixed: it
--          is only voided, once, and a voided one stays so.

CREATE TABLE "money_in" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "money_in_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"payee_id" bigint,
	"category_id" bigint,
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
	CONSTRAINT "money_in_kind" CHECK ("money_in"."kind" in ('capital', 'borrowed', 'refund', 'other')),
	CONSTRAINT "money_in_amount" CHECK ("money_in"."amount_cents" > 0 and "money_in"."amount_cents" <= 100000000000),
	CONSTRAINT "money_in_refund" CHECK (("money_in"."kind" = 'refund') = ("money_in"."category_id" is not null) and ("money_in"."kind" = 'refund') = ("money_in"."payee_id" is not null)),
	CONSTRAINT "money_in_text_len" CHECK (("money_in"."notes" is null or char_length("money_in"."notes") <= 2000) and ("money_in"."void_reason" is null or char_length("money_in"."void_reason") <= 500))
);
--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_payee_id_payees_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."payees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_voided_by_app_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "money_in_shop_date_idx" ON "money_in" USING btree ("shop_id","business_date");--> statement-breakpoint
CREATE INDEX "money_in_category_idx" ON "money_in" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "money_in_payee_idx" ON "money_in" USING btree ("payee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "money_in_idempotency_uq" ON "money_in" USING btree ("idempotency_key") WHERE "money_in"."idempotency_key" is not null;
--> statement-breakpoint
CREATE FUNCTION public.enforce_money_in() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  cat record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.voided_at IS NOT NULL THEN
      RAISE EXCEPTION 'Money in is written standing, and voided later.' USING ERRCODE = 'SC090';
    END IF;
    IF NEW.kind = 'refund' THEN
      SELECT pays_staff, system_key INTO cat FROM expense_categories WHERE id = NEW.category_id;
      IF cat.pays_staff OR cat.system_key IS NOT NULL THEN
        RAISE EXCEPTION 'A refund is not filed under category %, which pays staff or is the app''s own.',
          NEW.category_id USING ERRCODE = 'SC090';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM payee_categories
         WHERE payee_id = NEW.payee_id AND category_id = NEW.category_id AND is_active
      ) THEN
        RAISE EXCEPTION 'Supplier % is not paid under category %.', NEW.payee_id, NEW.category_id
          USING ERRCODE = 'SC090';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.voided_at IS NOT NULL AND (NEW.voided_at IS NULL OR NEW.voided_at <> OLD.voided_at
       OR NEW.void_reason IS DISTINCT FROM OLD.void_reason) THEN
    RAISE EXCEPTION 'Money in % was voided and stays so.', NEW.id USING ERRCODE = 'SC090';
  END IF;
  -- A merge repoints the supplier or category to the name kept; nothing else moves.
  IF NEW.shop_id <> OLD.shop_id OR NEW.business_date <> OLD.business_date
     OR NEW.kind <> OLD.kind OR NEW.amount_cents <> OLD.amount_cents
     OR NEW.notes IS DISTINCT FROM OLD.notes
     OR (NEW.category_id IS NULL) <> (OLD.category_id IS NULL)
     OR (NEW.payee_id IS NULL) <> (OLD.payee_id IS NULL) THEN
    RAISE EXCEPTION 'Money in % is fixed; void it and record it again.', NEW.id
      USING ERRCODE = 'SC090';
  END IF;
  IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL
     AND (NEW.void_reason IS NULL OR btrim(NEW.void_reason) = '') THEN
    RAISE EXCEPTION 'Voiding money in % needs a reason.', NEW.id USING ERRCODE = 'SC090';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER money_in_rules BEFORE INSERT OR UPDATE ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.enforce_money_in();--> statement-breakpoint
CREATE TRIGGER money_in_audit AFTER INSERT OR DELETE OR UPDATE ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER money_in_closed_period BEFORE INSERT OR UPDATE ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();--> statement-breakpoint
CREATE TRIGGER money_in_initial_version BEFORE INSERT ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER money_in_no_delete BEFORE DELETE ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER money_in_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER money_in_version BEFORE UPDATE ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER money_in_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();--> statement-breakpoint
CREATE TRIGGER money_in_shop_access BEFORE INSERT OR UPDATE ON public.money_in FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.money_in TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.money_in_id_seq TO statcat_app;
